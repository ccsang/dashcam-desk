package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// webViewLoopbackGuard is a local HTTP/CONNECT proxy that only forwards traffic
// targeting the host's exact 127.0.0.1 serverOrigin port and rejects everything else.
type webViewLoopbackGuard struct {
	port            int
	allowedHostPort string
	listener        net.Listener
	closed          atomic.Bool
	blocked         atomic.Int64
	wg              sync.WaitGroup
}

func startWebViewLoopbackGuard(serverOrigin string) (*webViewLoopbackGuard, error) {
	parsed, err := url.Parse(serverOrigin)
	if err != nil {
		return nil, fmt.Errorf("解析本地服务地址失败: %w", err)
	}
	if parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" {
		return nil, fmt.Errorf("WebView 回环守门仅支持 127.0.0.1 HTTP 地址: %s", serverOrigin)
	}
	port := parsed.Port()
	if port == "" {
		return nil, fmt.Errorf("本地服务地址缺少端口: %s", serverOrigin)
	}
	allowedHostPort := net.JoinHostPort("127.0.0.1", port)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("启动 WebView 回环守门代理失败: %w", err)
	}
	addr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		_ = listener.Close()
		return nil, errors.New("无法解析回环守门代理监听端口")
	}
	g := &webViewLoopbackGuard{
		port:            addr.Port,
		allowedHostPort: allowedHostPort,
		listener:        listener,
	}
	g.wg.Add(1)
	go g.acceptLoop()
	return g, nil
}

func (g *webViewLoopbackGuard) BlockedCount() int64 {
	return g.blocked.Load()
}

func (g *webViewLoopbackGuard) Close() error {
	if !g.closed.CompareAndSwap(false, true) {
		return nil
	}
	err := g.listener.Close()
	g.wg.Wait()
	return err
}

func (g *webViewLoopbackGuard) acceptLoop() {
	defer g.wg.Done()
	for {
		conn, err := g.listener.Accept()
		if err != nil {
			if g.closed.Load() {
				return
			}
			continue
		}
		g.wg.Add(1)
		go func(c net.Conn) {
			defer g.wg.Done()
			g.handleConn(c)
		}(conn)
	}
}

func (g *webViewLoopbackGuard) handleConn(client net.Conn) {
	defer client.Close()
	_ = client.SetReadDeadline(time.Now().Add(3 * time.Second))
	reader := bufio.NewReader(client)
	req, err := http.ReadRequest(reader)
	if err != nil {
		g.reject(client)
		return
	}
	if req.Method == http.MethodConnect {
		target := req.Host
		if target == "" && req.URL != nil {
			target = req.URL.Host
		}
		if target != g.allowedHostPort {
			g.reject(client)
			return
		}
		_ = client.SetDeadline(time.Time{})
		g.tunnelAllowed(client, reader)
		return
	}
	if !g.isAllowedHTTPRequest(req) {
		g.reject(client)
		return
	}
	_ = client.SetDeadline(time.Time{})
	g.forwardAllowedHTTP(client, req)
}

func (g *webViewLoopbackGuard) isAllowedHTTPRequest(req *http.Request) bool {
	if req.URL == nil {
		return false
	}
	if req.URL.IsAbs() {
		return req.URL.Scheme == "http" && req.URL.Host == g.allowedHostPort && (req.Host == "" || req.Host == g.allowedHostPort)
	}
	return req.Host == g.allowedHostPort
}

func (g *webViewLoopbackGuard) reject(client net.Conn) {
	g.blocked.Add(1)
	_, _ = io.WriteString(client, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
}

func (g *webViewLoopbackGuard) tunnelAllowed(client net.Conn, clientReader *bufio.Reader) {
	// Always dial the hardcoded allowed loopback host:port, never parsed user input.
	upstream, err := net.DialTimeout("tcp", g.allowedHostPort, 3*time.Second)
	if err != nil {
		_, _ = io.WriteString(client, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		return
	}
	defer upstream.Close()
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(upstream, clientReader)
		if tc, ok := upstream.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(client, upstream)
		if tc, ok := client.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
		done <- struct{}{}
	}()
	<-done
	<-done
}

func (g *webViewLoopbackGuard) forwardAllowedHTTP(client net.Conn, req *http.Request) {
	// Always dial the hardcoded allowed loopback host:port, never parsed user input.
	upstream, err := net.DialTimeout("tcp", g.allowedHostPort, 3*time.Second)
	if err != nil {
		_, _ = io.WriteString(client, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		return
	}
	defer upstream.Close()
	outReq := req.Clone(req.Context())
	outReq.URL.Scheme = ""
	outReq.URL.Host = ""
	outReq.RequestURI = ""
	outReq.Host = g.allowedHostPort
	outReq.Close = true
	if strings.EqualFold(outReq.Header.Get("Proxy-Connection"), "keep-alive") {
		outReq.Header.Del("Proxy-Connection")
	}
	outReq.Header.Del("Proxy-Authorization")
	if err := outReq.Write(upstream); err != nil {
		return
	}
	_, _ = io.Copy(client, upstream)
}
