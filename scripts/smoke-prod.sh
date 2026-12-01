#!/usr/bin/env bash
# 生产环境冒烟检查（只读，不写入数据）
# 用法：bash scripts/smoke-prod.sh [https://your-worker.example.com]
set -euo pipefail

BASE="${1:-${PROD_URL:-https://aiagents-work.52pika.workers.dev}}"
BASE="${BASE%/}"

pass=0
fail=0
body=""

check() {
	local name="$1" expected="$2" url="$3"
	local resp code
	resp=$(curl -s -w $'\n%{http_code}' --max-time 30 "$url" || true)
	code="${resp##*$'\n'}"
	body="${resp%$'\n'*}"
	if [ "$code" = "$expected" ]; then
		echo "PASS $name ($code)"
		pass=$((pass + 1))
	else
		echo "FAIL $name expected $expected got $code <- $url"
		printf '%s\n' "$body" | head -c 300
		echo
		fail=$((fail + 1))
	fi
}

# POST 检查：用于验证写接口的鉴权/校验链路，只发送必然被拒绝的请求，不产生数据
check_post() {
	local name="$1" expected="$2" url="$3" data="$4"
	local resp code
	resp=$(curl -s -w $'\n%{http_code}' --max-time 30 -X POST \
		-H 'content-type: application/json' --data "$data" "$url" || true)
	code="${resp##*$'\n'}"
	body="${resp%$'\n'*}"
	if [ "$code" = "$expected" ]; then
		echo "PASS $name ($code)"
		pass=$((pass + 1))
	else
		echo "FAIL $name expected $expected got $code <- $url"
		printf '%s\n' "$body" | head -c 300
		echo
		fail=$((fail + 1))
	fi
}

echo "Smoke testing $BASE"

check "health" 200 "$BASE/api/health"
if printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q '"db":"ok"'; then
	echo "PASS health payload (db reachable)"
	pass=$((pass + 1))
else
	echo "FAIL health payload: $body"
	fail=$((fail + 1))
fi

check "unauthenticated gateway rejects" 401 "$BASE/v1/models"
check "spa root" 200 "$BASE/"
if printf '%s' "$body" | grep -qi "Pika AI"; then
	echo "PASS spa shell"
	pass=$((pass + 1))
else
	echo "FAIL spa shell does not mention Pika AI"
	fail=$((fail + 1))
fi

check "spa deep link" 200 "$BASE/workbench"
check "admin guard" 401 "$BASE/api/admin/stats"
check_post "signup code rejects bad email" 400 "$BASE/api/auth/send-code" '{"email":"not-an-email"}'
check_post "signup rejects short password" 400 "$BASE/api/auth/signup" '{"email":"smoke@pika.test","username":"smoke","password":"123"}'
check_post "signin rejects unknown user" 401 "$BASE/api/auth/signin" '{"email":"smoke@pika.test","password":"PikaSmoke12345"}'

echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
