// Loopback only. Octez opens a new local HTTP connection for each call.
// The upstream TLS pool outlives those calls, but no responses are cached.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const rpcHost = "rpc.snet.teztnets.com"

type counters struct {
	calls, dials, sent, failures atomic.Uint64
}

// Count encrypted bytes on the wire, including TLS handshakes, not RPC bodies.
type meteredConn struct {
	net.Conn
	sent *atomic.Uint64
}

func (c meteredConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	c.sent.Add(uint64(n))
	return n, err
}

func upstream(stats *counters) *http.Transport {
	d := &net.Dialer{Timeout: 6 * time.Second, KeepAlive: 30 * time.Second}
	return &http.Transport{
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			c, err := d.DialContext(ctx, network, address)
			if err != nil {
				return nil, err
			}
			stats.dials.Add(1)
			return meteredConn{c, &stats.sent}, nil
		},
		MaxIdleConns: 16, MaxIdleConnsPerHost: 16, IdleConnTimeout: 60 * time.Second,
		TLSHandshakeTimeout: 8 * time.Second, ResponseHeaderTimeout: 20 * time.Second,
		DisableCompression: true,
	}
}

func handler(host string, transport http.RoundTripper, stats *counters) http.Handler {
	p := &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme = "https"
			r.Out.URL.Host = host
			r.Out.Host = host
			// A downstream Connection: close must not close the upstream connection.
			r.Out.Close = false
		},
		FlushInterval: -1, // heads, validated blocks and mempool operations are streams
		ErrorLog:      log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) {
				return
			}
			stats.failures.Add(1)
			http.Error(w, "Snet RPC unavailable", http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.IsAbs() || r.URL.Host != "" || r.Method == http.MethodConnect || r.Header.Get("Upgrade") != "" {
			http.Error(w, "unsupported request", http.StatusBadRequest)
			return
		}
		stats.calls.Add(1)
		p.ServeHTTP(w, r)
	})
}

// Best-effort container TX includes direct DAL traffic and protocol overhead.
// Render's hourly metric remains authoritative for billing.
func networkTX() (uint64, bool) {
	b, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return 0, false
	}
	var total uint64
	var found bool
	for _, line := range strings.Split(string(b), "\n") {
		name, data, ok := strings.Cut(line, ":")
		if !ok || strings.TrimSpace(name) == "lo" {
			continue
		}
		f := strings.Fields(data)
		if len(f) < 9 {
			continue
		}
		if n, e := strconv.ParseUint(f[8], 10, 64); e == nil {
			total += n
			found = true
		}
	}
	return total, found
}

func (s *counters) report() {
	start := time.Now()
	base, available := networkTX()
	for minute := 1; ; minute++ {
		time.Sleep(time.Minute)
		if minute > 3 && minute%15 != 0 {
			continue
		}
		tx := "unknown"
		if now, ok := networkTX(); available && ok && now >= base {
			tx = strconv.FormatUint(now-base, 10)
		}
		log.Printf("Snet RPC pool elapsed_s=%.0f calls=%d connections=%d errors=%d rpc_tx_bytes=%d network_tx_bytes=%s", time.Since(start).Seconds(), s.calls.Load(), s.dials.Load(), s.failures.Load(), s.sent.Load(), tx)
	}
}

func main() {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	stats := new(counters)
	srv := &http.Server{Handler: handler(rpcHost, upstream(stats), stats), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute}
	go stats.report()
	// The parent receives only this address over a private, temporary file.
	fmt.Println("http://" + l.Addr().String())
	log.Fatal(srv.Serve(l))
}
