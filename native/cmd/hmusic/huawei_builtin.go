package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"sync"

	"tinglan/native/internal/huawei"
	"tinglan/native/internal/source"
	"tinglan/native/internal/storage"
)

// huaweiBuiltin integrates Huawei Music directly inside the host process,
// eliminating the external plugin subprocess hop while preserving full session
// compatibility with existing Tinglan profiles.
type huaweiBuiltin struct {
	store   *storage.Store
	client  *huawei.Client
	adapter *huawei.SourceAdapter

	mu      sync.RWMutex
	session *source.Session
}

func newHuaweiBuiltin(store *storage.Store) *huaweiBuiltin {
	b := &huaweiBuiltin{
		store:  store,
		client: huawei.NewClient(),
	}
	b.adapter = huawei.NewSourceAdapter(b.client, b.currentSession)
	b.loadInitialSession()
	return b
}

func (b *huaweiBuiltin) currentSession() *source.Session {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.session
}

func (b *huaweiBuiltin) Adapter() *huawei.SourceAdapter {
	return b.adapter
}

func (b *huaweiBuiltin) loadInitialSession() {
	if b.store == nil {
		return
	}
	if sess, err := b.store.LoadSession(); err == nil && sess != nil && sess.Token != "" && sess.UserID != "" {
		b.mu.Lock()
		b.session = sess
		b.mu.Unlock()
		return
	}
	// Migrate session stored in the plugin secret namespace seamlessly.
	raw, err := b.store.LoadSecret("plugin.session.huawei")
	if err != nil {
		return
	}
	var doc struct {
		Entries map[string]struct {
			Value string `json:"value"`
		} `json:"entries"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return
	}
	entry, ok := doc.Entries["session"]
	if !ok || entry.Value == "" {
		return
	}
	decoded, err := base64.StdEncoding.DecodeString(entry.Value)
	if err != nil {
		return
	}
	hwSess, err := huawei.ImportSession(string(decoded))
	if err != nil {
		return
	}
	neutral := huawei.NeutralSession(hwSess)
	if neutral == nil {
		return
	}
	_ = b.store.SaveSession(neutral)
	b.mu.Lock()
	b.session = neutral
	b.mu.Unlock()
}

// SignIn opens the isolated WebView2 authorization window, exchanges the PKCE
// code for a music session, validates it, and persists it locally.
func (b *huaweiBuiltin) SignIn(ctx context.Context) (source.AuthStatus, error) {
	sess, err := b.adapter.SignIn(ctx)
	if err != nil {
		return b.Status(ctx), err
	}
	b.mu.Lock()
	b.session = sess
	b.mu.Unlock()
	if b.store != nil {
		_ = b.store.SaveSession(sess)
	}
	return b.Status(ctx), nil
}

// Verify checks the stored session against Huawei Music servers.
func (b *huaweiBuiltin) Verify(ctx context.Context) (source.AuthStatus, error) {
	status, err := b.adapter.Auth().Verify(ctx)
	if err == nil && status.State == source.AuthExpired {
		b.mu.Lock()
		b.session = nil
		b.mu.Unlock()
		if b.store != nil {
			_ = b.store.DeleteSession()
		}
	}
	return status, err
}

// Status returns the current local auth status without network I/O.
func (b *huaweiBuiltin) Status(ctx context.Context) source.AuthStatus {
	status, err := b.adapter.Auth().Status(ctx)
	if err != nil {
		return source.AuthStatus{State: source.AuthSignedOut}
	}
	return status
}

// Logout clears the in-memory and encrypted on-disk Huawei Music session.
func (b *huaweiBuiltin) Logout() error {
	b.mu.Lock()
	b.session = nil
	b.mu.Unlock()
	if b.store != nil {
		return b.store.DeleteSession()
	}
	return nil
}
