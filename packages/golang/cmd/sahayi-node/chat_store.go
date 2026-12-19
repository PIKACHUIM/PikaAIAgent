package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

const chatStoreLimit = 512 * 1024
const interruptedMessage = "节点在收到最终结果前中断，本轮结果未知。为避免重复执行，请核实后新建对话。"

type savedChat struct {
	Header   remoteSession `json:"session"`
	Messages []chatMessage `json:"messages"`
	Latest   string        `json:"latest_request_id"`
	Upstream string        `json:"upstream_id,omitempty"`
}
type chatStore struct {
	path    string
	crypto  cipher.AEAD
	binding string
	lock    *os.File
}

// One writer per paired device. A crash releases the OS lock and leaves either the old
// snapshot or the new snapshot. The pairing secret protects the snapshot on disk.
func (m *chatManager) openStore(dir string, cfg nodeConfig) error {
	if cfg.DeviceID == "" || len(cfg.Token) < 32 {
		return errors.New("设备配对信息不完整")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return errors.New("会话存储需要私有目录")
	}
	binding := stableID(cfg.Server + "/" + cfg.DeviceID)
	key := sha256.Sum256([]byte("sahayi-chat-store-v1\x00" + cfg.Token))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return err
	}
	s := &chatStore{path: filepath.Join(dir, binding+".bin"), crypto: aead, binding: binding}
	s.lock, err = lockChatFile(s.path + ".lock")
	if err != nil {
		return fmt.Errorf("获取设备会话存储锁: %w", err)
	}
	m.store = s
	if err = m.restore(cfg); err != nil {
		m.closeStore()
		return err
	}
	return nil
}
func (m *chatManager) closeStore() {
	if m.store != nil {
		m.store.lock.Close()
		m.store = nil
	}
}
func (m *chatManager) restore(cfg nodeConfig) error {
	s := m.store
	f, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	data, err := io.ReadAll(io.LimitReader(f, chatStoreLimit+1))
	err = errors.Join(err, f.Close())
	if err != nil {
		return err
	}
	if len(data) > chatStoreLimit {
		return errors.New("会话快照过大")
	}
	plain, err := s.crypto.Open(nil, nil, data, []byte(s.binding))
	if err != nil {
		return errors.New("会话快照校验失败")
	}
	var rows []savedChat
	if err = json.Unmarshal(plain, &rows); err != nil {
		return err
	}
	if len(rows) > 12 {
		return errors.New("会话数量超限")
	}
	workspaces := map[string]bool{}
	for _, root := range cfg.Workspaces {
		workspaces[stableID(cfg.DeviceID+"/"+root)] = true
	}
	runtimes := map[string]bool{}
	for driver := range m.programs {
		runtimes[stableID(cfg.DeviceID+"/"+driver)] = true
	}
	changed := false
	for _, row := range rows {
		h := row.Header
		if !workspaces[h.WorkspaceID] || !runtimes[h.RuntimeID] {
			changed = true
			continue
		}
		session := &chatSession{remoteSession: h, messages: row.Messages, latest: row.Latest, upstream: row.Upstream}
		if h.State == "running" {
			session.markUnknown()
			changed = true
		}
		m.sessions = append(m.sessions, session)
	}
	if changed {
		return m.save()
	}
	return nil
}
func (s *chatSession) markUnknown() {
	s.State = "waiting_for_user"
	s.messages = appendHistory(s.messages, chatMessage{"assistant", interruptedMessage})
	s.Cursor++
}

// Called with the manager mutex held during normal operation. On a failed commit
// no further operations may observe uncommitted memory or start a runtime.
func (m *chatManager) save() error {
	if m.store == nil {
		return nil
	}
	s := m.store
	rows := make([]savedChat, 0, len(m.sessions))
	for _, c := range m.sessions {
		rows = append(rows, savedChat{c.remoteSession, c.messages, c.latest, c.upstream})
	}
	plain, err := json.Marshal(rows)
	if err == nil {
		data := s.crypto.Seal(nil, nil, plain, []byte(s.binding))
		if len(data) > chatStoreLimit {
			err = errors.New("会话快照过大")
		} else {
			err = replaceChatSnapshot(s.path, data)
		}
	}
	if err != nil {
		m.storageFailed = true
	}
	return err
}
func replaceChatSnapshot(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".sahayi-chat-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		return err
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		d, err := os.Open(dir)
		if err != nil {
			return err
		}
		defer d.Close()
		return d.Sync()
	}
	return nil
}
