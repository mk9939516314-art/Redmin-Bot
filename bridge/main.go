// Redmin NetherNet bridge.
// Since Bedrock 26.60 dedicated servers only accept NetherNet (WebRTC + HTTP signalling on the
// TCP server-port). The Node.js bot still speaks classic RakNet, so this tiny program listens for
// the bot on 127.0.0.1 (RakNet) and connects to the real server over NetherNet, relaying packets.
package main

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"flag"
	"log"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	remote := flag.String("remote", env("BRIDGE_REMOTE", ""), "server signalling URL, e.g. http://host:port")
	local := flag.String("local", env("BRIDGE_LOCAL", "127.0.0.1:19140"), "local address for the bot")
	localNet := flag.String("localnet", env("BRIDGE_LOCALNET", "tcpframe"), "local transport: tcpframe or raknet")
	flag.Parse()
	if *remote == "" {
		host := env("MC_HOST", "paid34.skilloraclouds.com")
		port := env("MC_PORT", "25589")
		*remote = "http://" + host + ":" + port
	}
	if !strings.Contains(*remote, "://") {
		*remote = "http://" + *remote
	}
	fixDNS()
	log.SetFlags(log.Ltime)
	log.Printf("[bridge] bot -> %s (%s)  |  server -> %s (NetherNet)", *local, *localNet, *remote)

	listener, err := minecraft.ListenConfig{
		AuthenticationDisabled: true,
		StatusProvider:         minecraft.NewStatusProvider("Redmin bridge", "Redmin"),
	}.Listen(*localNet, *local)
	if err != nil {
		log.Fatalf("[bridge] listen failed: %v", err)
	}
	defer listener.Close()
	log.Printf("[bridge] READY")
	for {
		c, err := listener.Accept()
		if err != nil {
			log.Fatalf("[bridge] accept: %v", err)
		}
		go handle(c.(*minecraft.Conn), listener, *remote)
	}
}

func handle(conn *minecraft.Conn, listener *minecraft.Listener, remote string) {
	id := conn.IdentityData()
	log.Printf("[bridge] bot connected as %q, dialing server...", id.DisplayName)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	// Keep the same player identity on every login so the server restores the
	// saved inventory/position instead of creating a brand new player.
	cd := conn.ClientData()
	sum := md5.Sum([]byte("redmin-identity:" + strings.ToLower(id.DisplayName)))
	h := hex.EncodeToString(sum[:])
	stable := h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
	// "Redmin" keeps whatever identity it always had (so its saved data stays); any other name
	// (test bots etc.) gets its own identity derived from the name so they never collide.
	if id.Identity == "" || !strings.EqualFold(id.DisplayName, "Redmin") {
		id.Identity = stable
	}
	cd.SelfSignedID = stable
	cd.ClientRandomID = int64(sum[0])<<56 | int64(sum[1])<<48 | int64(sum[2])<<40 | int64(sum[3])<<32 | int64(sum[4])<<24 | int64(sum[5])<<16 | int64(sum[6])<<8 | int64(sum[7])
	log.Printf("[bridge] identity uuid=%s xuid=%q", id.Identity, id.XUID)
	serverConn, err := minecraft.Dialer{
		ClientData:   cd,
		IdentityData: id,
	}.DialContext(ctx, "nethernet", remote)
	if err != nil {
		log.Printf("[bridge] SERVER CONNECT FAILED: %v", err)
		_ = listener.Disconnect(conn, "bridge: "+err.Error())
		return
	}
	log.Printf("[bridge] connected to server over NetherNet")

	var g sync.WaitGroup
	var startErr, spawnErr error
	g.Add(2)
	go func() { defer g.Done(); startErr = conn.StartGame(serverConn.GameData()) }()
	go func() { defer g.Done(); spawnErr = serverConn.DoSpawn() }()
	g.Wait()
	if startErr != nil || spawnErr != nil {
		log.Printf("[bridge] spawn failed: start=%v spawn=%v", startErr, spawnErr)
		_ = serverConn.Close()
		_ = listener.Disconnect(conn, "bridge: spawn failed")
		return
	}
	log.Printf("[bridge] SPAWNED in server, relaying packets")

	go func() {
		defer listener.Disconnect(conn, "connection lost")
		defer serverConn.Close()
		for {
			pk, err := conn.ReadPacket()
			if err != nil {
				log.Printf("[bridge] bot read error: %v", err)
				return
			}
			if err := serverConn.WritePacket(pk); err != nil {
				log.Printf("[bridge] write to server failed (packet %T): %v", pk, err)
				var disc minecraft.DisconnectError
				if errors.As(err, &disc) {
					_ = listener.Disconnect(conn, disc.Error())
				}
				return
			}
		}
	}()
	go func() {
		defer serverConn.Close()
		defer listener.Disconnect(conn, "connection lost")
		for {
			pk, err := serverConn.ReadPacket()
			if err != nil {
				var disc minecraft.DisconnectError
				if errors.As(err, &disc) {
					log.Printf("[bridge] server disconnected bot: %s", disc.Error())
					_ = listener.Disconnect(conn, disc.Error())
				} else {
					log.Printf("[bridge] server read error: %v", err)
				}
				return
			}
			if err := conn.WritePacket(pk); err != nil {
				log.Printf("[bridge] write to bot failed (packet %T): %v", pk, err)
				return
			}
		}
	}()
}

// Android/Termux has no /etc/resolv.conf, which breaks Go's pure DNS resolver.
func fixDNS() {
	if _, err := os.Stat("/etc/resolv.conf"); err == nil {
		return
	}
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			d := net.Dialer{Timeout: 5 * time.Second}
			c, err := d.DialContext(ctx, "udp", "1.1.1.1:53")
			if err != nil {
				return d.DialContext(ctx, "udp", "8.8.8.8:53")
			}
			return c, nil
		},
	}
}
