package manager

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
)

// SessionCipher is scoped to one device and one RPC, never shared between clients.
type SessionCipher struct{ gcm cipher.AEAD }

var wire64 = base64.RawURLEncoding.Strict()

func NewHandshake() (*ecdh.PrivateKey, string, error) {
	private, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", err
	}
	return private, wire64.EncodeToString(private.PublicKey().Bytes()), nil
}

// A locally exchanged 256-bit PSK authenticates the ephemeral exchange. Without
// one the relay must be trusted for identity, even though payloads are encrypted.
func DeriveSession(private *ecdh.PrivateKey, peerPublic, device, id, pairingKey string) (*SessionCipher, error) {
	if private == nil || device == "" || id == "" || len(peerPublic) != 43 {
		return nil, ErrUnauthorized
	}
	raw, err := wire64.DecodeString(peerPublic)
	if err != nil {
		return nil, ErrUnauthorized
	}
	peer, err := ecdh.X25519().NewPublicKey(raw)
	if err != nil {
		return nil, ErrUnauthorized
	}
	shared, err := private.ECDH(peer)
	if err != nil {
		return nil, ErrUnauthorized
	}
	salt, err := hex.DecodeString(pairingKey)
	if err != nil || pairingKey != "" && len(salt) != 32 {
		return nil, ErrUnauthorized
	}
	mode := "trusted-relay"
	if pairingKey != "" {
		mode = "paired"
	}
	key, err := hkdf.Key(sha256.New, shared, salt, "sahayi-manager.v2\x00"+mode+"\x00"+device+"\x00"+id, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &SessionCipher{aead}, nil
}

func (c *SessionCipher) Seal(kind string, data []byte) (string, string, error) {
	if len(data) > 48_000 {
		return "", "", errors.New("frame_too_large")
	}
	sealed := c.gcm.Seal(nil, nil, data, []byte(kind))
	return wire64.EncodeToString(sealed[:12]), wire64.EncodeToString(sealed[12:]), nil
}
func (c *SessionCipher) Open(kind, nonce, body string) ([]byte, error) {
	n, err := wire64.DecodeString(nonce)
	if err != nil || len(n) != 12 || len(body) > 64024 {
		return nil, ErrUnauthorized
	}
	sealed, err := wire64.DecodeString(body)
	if err != nil {
		return nil, ErrUnauthorized
	}
	data, err := c.gcm.Open(nil, nil, append(n, sealed...), []byte(kind))
	if err != nil {
		return nil, ErrUnauthorized
	}
	return data, nil
}
