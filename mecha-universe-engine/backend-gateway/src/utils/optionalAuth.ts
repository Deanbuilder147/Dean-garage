/**
 * 柔性鉴权中间件（观战友好版）—— P0-3 /state 专用
 * ------------------------------------------------------------------
 * 与 middleware/auth.ts 的 authenticate 的唯一差别：
 *   authenticate        ：无 token + 非公开路径 → 401（强制登录）
 *   authenticateOptional：无 token → 放行（按「观众」处理，isAuthenticated=false）
 *
 * 语义（与 P0-3 需求逐条对齐）：
 *   1. 无 Authorization 头        → next()，req.auth 保持 undefined（调用方按观众裁切视角）
 *   2. 有 token 且验签通过        → 挂 req.auth / req.user，isAuthenticated = true
 *   3. 有 token 但过期/伪造/无效   → 401（绝不降级为观众：否则伪造者可静默探测）
 *
 * 设计纪律：不读 query / body 中的任何身份字段，身份只来自 JWT（防伪造）。
 */

import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ErrorCode } from '@mecha/shared-kernel';
import type { AuthPayload } from '@mecha/shared-kernel';
import { config } from '../config.js';

export function authenticateOptional(req: Request, res: Response, next: NextFunction): void {
  req.isAuthenticated = false;

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

  // ① 无 token：放行，按观众处理
  if (!token) {
    next();
    return;
  }

  // ② 有 token：验签；失败一律 401
  try {
    const payload = jwt.verify(token, config.jwt.secret) as AuthPayload;
    req.auth = payload;
    req.user = payload;
    req.isAuthenticated = true;
    next();
  } catch (err: unknown) {
    const code = err instanceof jwt.TokenExpiredError
      ? ErrorCode.AUTH_TOKEN_EXPIRED
      : ErrorCode.AUTH_TOKEN_INVALID;
    res.status(401).json({
      error: code,
      message: code === ErrorCode.AUTH_TOKEN_EXPIRED ? '登录已过期，请重新登录' : '无效的认证凭据',
    });
  }
}
