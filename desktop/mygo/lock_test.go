package main

import (
	"testing"
)

func TestAcquireProfileLockIsExclusiveAndReusable(t *testing.T) {
	dir := t.TempDir()

	first, err := acquireProfileLock(dir)
	if err != nil {
		t.Fatalf("first acquireProfileLock failed: %v", err)
	}

	if second, err := acquireProfileLock(dir); err == nil {
		_ = second.Close()
		_ = first.Close()
		t.Fatal("expected second acquireProfileLock on locked dir to fail")
	}

	if err := first.Close(); err != nil {
		t.Fatalf("closing first lock failed: %v", err)
	}

	third, err := acquireProfileLock(dir)
	if err != nil {
		t.Fatalf("re-acquiring lock after close failed: %v", err)
	}
	if err := third.Close(); err != nil {
		t.Fatalf("closing third lock failed: %v", err)
	}
}
