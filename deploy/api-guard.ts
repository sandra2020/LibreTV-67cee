import { NextResponse } from 'next/server';
import { isPasswordConfigured, sessionFromCookieHeader } from './auth';

/**
 * 分时密码：北京时间 9:00–18:00 需要密码访问，其余时段免密公开。
 * 北京时间 = UTC+8（无夏令时），按 UTC 小时换算即可，不依赖运行环境时区。
 */
export function isPasswordRequiredNow(now = new Date()): boolean {
  if (!isPasswordConfigured()) return false;
  const beijingHour = (now.getUTCHours() + 8) % 24;
  return beijingHour >= 9 && beijingHour < 18;
}

/** API Route 共享守卫：免密时段/未配置 PASSWORD 直接放行；密码时段未登录返回 401 */
export function guardRequest(req: Request): NextResponse | null {
  if (!isPasswordRequiredNow()) {
    return null;
  }
  if (!sessionFromCookieHeader(req.headers.get('cookie'))) {
    return NextResponse.json({ error: '未登录' }, { status: 401 });
  }
  return null;
}

export function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}
