package main

// tcpframe: a tiny local transport between the Node.js bot and this bridge.
// Each Minecraft batch (incl. the 0xfe header) is sent as [4-byte big-endian length][payload]
// over a localhost TCP socket. Much simpler and more reliable than RakNet for a local hop.

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"net"
	"sync"

	"github.com/sandertv/gophertunnel/minecraft"
)

func init() {
	minecraft.RegisterNetwork("tcpframe", func(*slog.Logger) minecraft.Network { return tcpNet{} })
}

type tcpNet struct{}

func (tcpNet) DialContext(ctx context.Context, address string) (net.Conn, error) {
	var d net.Dialer
	c, err := d.DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, err
	}
	return newFrameConn(c), nil
}

func (tcpNet) PingContext(context.Context, string) ([]byte, error) {
	return nil, errors.New("tcpframe: ping not supported")
}

func (tcpNet) Listen(address string) (minecraft.NetworkListener, error) {
	l, err := net.Listen("tcp", address)
	if err != nil {
		return nil, err
	}
	return &frameListener{Listener: l}, nil
}

type frameListener struct{ net.Listener }

func (l *frameListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	if tc, ok := c.(*net.TCPConn); ok {
		_ = tc.SetNoDelay(true)
	}
	return newFrameConn(c), nil
}
func (l *frameListener) ID() int64        { return 0x52656d696e }
func (l *frameListener) PongData([]byte) {}

type frameConn struct {
	net.Conn
	r       *bufio.Reader
	wmu     sync.Mutex
	pending []byte
}

func newFrameConn(c net.Conn) *frameConn { return &frameConn{Conn: c, r: bufio.NewReaderSize(c, 1<<16)} }

// ReadPacket implements packet.PacketReader: returns one complete batch.
func (c *frameConn) ReadPacket() ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(c.r, hdr[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr[:])
	if n > 64<<20 {
		return nil, errors.New("tcpframe: frame too large")
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(c.r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

// Read returns one frame per call (fallback for code that does not use ReadPacket).
func (c *frameConn) Read(b []byte) (int, error) {
	if len(c.pending) == 0 {
		p, err := c.ReadPacket()
		if err != nil {
			return 0, err
		}
		c.pending = p
	}
	n := copy(b, c.pending)
	c.pending = c.pending[n:]
	return n, nil
}

func (c *frameConn) Write(b []byte) (int, error) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	out := make([]byte, 4+len(b))
	binary.BigEndian.PutUint32(out, uint32(len(b)))
	copy(out[4:], b)
	if _, err := c.Conn.Write(out); err != nil {
		return 0, err
	}
	return len(b), nil
}
