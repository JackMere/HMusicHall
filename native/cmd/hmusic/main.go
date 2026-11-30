package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	profile := flag.String("profile", "", "explicit profile directory")
	serveOnly := flag.Bool("serve-only", false, "run local HTTP/WS server without opening GUI window")
	addr := flag.String("addr", "127.0.0.1:0", "listen address for local server")
	flag.Parse()

	profileDir := *profile
	if profileDir == "" {
		var err error
		profileDir, err = defaultProfileDir()
		if err != nil {
			log.Fatal("resolve profile dir:", err)
		}
	}

	engine, err := NewEngine(profileDir, !*serveOnly)
	if err != nil {
		log.Fatal("initialize engine:", err)
	}
	defer engine.Close()

	srv, err := NewServer(engine, *addr)
	if err != nil {
		log.Fatal("start local server:", err)
	}
	defer srv.Close()

	if *serveOnly {
		fmt.Printf("HMUSIC_URL=%s\n", srv.BaseURL())
		fmt.Printf("HMUSIC_TOKEN=%s\n", srv.Token())
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGINT, syscall.SIGTERM)
		<-ch
		return
	}

	if err := runWindow(srv.BaseURL(), profileDir, engine, srv); err != nil {
		log.Fatal("window failed:", err)
	}
}
