//go:build installerpayload

package main

import _ "embed"

//go:embed payload.zip
var embeddedPayload []byte

func resolvePayloadBytes(_ string) ([]byte, error) {
	return embeddedPayload, nil
}
