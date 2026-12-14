//go:build !windows

package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// На Linux и macOS секреты шифруются AES-256-GCM ключом из файла
// secret.key в папке настроек (права 0600).

const secretPrefix = "aes:"

var (
	keyOnce sync.Once
	keyData []byte
	keyErr  error
)

func localKey() ([]byte, error) {
	keyOnce.Do(func() {
		p := filepath.Join(configDir(), "secret.key")
		if b, err := os.ReadFile(p); err == nil && len(b) == 32 {
			keyData = b
			return
		}
		k := make([]byte, 32)
		if _, keyErr = rand.Read(k); keyErr != nil {
			return
		}
		if keyErr = os.WriteFile(p, k, 0o600); keyErr != nil {
			return
		}
		keyData = k
	})
	return keyData, keyErr
}

func protect(plain []byte) ([]byte, error) {
	if len(plain) == 0 {
		return nil, nil
	}
	k, err := localKey()
	if err != nil {
		return nil, err
	}
	block, _ := aes.NewCipher(k)
	gcm, _ := cipher.NewGCM(block)
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plain, nil), nil
}

func unprotect(enc []byte) ([]byte, error) {
	k, err := localKey()
	if err != nil {
		return nil, err
	}
	block, _ := aes.NewCipher(k)
	gcm, _ := cipher.NewGCM(block)
	if len(enc) < gcm.NonceSize() {
		return nil, errors.New("secret too short")
	}
	return gcm.Open(nil, enc[:gcm.NonceSize()], enc[gcm.NonceSize():], nil)
}
