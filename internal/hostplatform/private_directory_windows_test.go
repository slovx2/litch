package hostplatform

import (
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestProtectOwnedDirectory(t *testing.T) {
	dir := t.TempDir()
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	if err := ProtectOwnedDirectory(dir); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "private")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ProtectOwnedDirectory(file); err == nil {
		t.Fatal("私有目录命令不应接受普通文件")
	}
	for _, path := range []string{dir, file} {
		sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
			windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		acl, _, err := sd.DACL()
		if err != nil || acl == nil {
			t.Fatalf("无 DACL：%v", err)
		}
		if path == dir {
			owner, _, err := sd.Owner()
			if err != nil || !owner.Equals(user.User.Sid) {
				t.Fatalf("目录属主不是当前用户：%v", err)
			}
			control, _, err := sd.Control()
			if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
				t.Fatalf("目录仍在继承外部 ACL：%v", err)
			}
		}
		want := map[string]bool{"S-1-5-18": true, user.User.Sid.String(): true}
		for i := uint32(0); i < uint32(acl.AceCount); i++ {
			var ace *windows.ACCESS_ALLOWED_ACE
			if err := windows.GetAce(acl, i, &ace); err != nil {
				t.Fatal(err)
			}
			sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart)).String()
			if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !want[sid] {
				t.Fatalf("出现额外权限：%s（%s）", sid, filepath.Base(path))
			}
			delete(want, sid)
		}
		if len(want) != 0 {
			t.Fatalf("缺少私有 ACL：%v（%s）", want, filepath.Base(path))
		}
	}
}
