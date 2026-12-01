/**
 * 密码哈希与校验（bcrypt-edge，兼容旧 bcrypt 哈希）
 */

import { compareSync, hashSync } from "bcrypt-edge";

export function hashPassword(password: string): string {
	return hashSync(password, 10);
}

export function verifyPassword(password: string, hash: string): boolean {
	try {
		return compareSync(password, hash);
	} catch {
		return false;
	}
}
