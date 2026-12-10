// Talks to the competition server. With no server configured (VITE_API_BASE empty), the game runs fully
// offline: compete runs are kept on this browser, as in the preview build.
import type { History, Move } from '../shared/sim.ts';
import type { RingName } from '../shared/rules.ts';

export const API_BASE: string = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
export const ONLINE = !!API_BASE;

export interface ServerRun { id: string; score: number; rings: number; ringNames: RingName[]; eaten: number; len: number; bestCombo: number; timeMs: number; at: number; ended: string }
export interface Me { name: string; runs: ServerRun[]; used: number; left: number; done: boolean; rank: number | null; players: number; closesAt: string | null; open: boolean }
export interface Leader { rank: number; name: string; rings: number; ringNames: RingName[]; score: number }
export interface Board { top: Leader[]; players: number; closesAt: string | null; updatedAt: string }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

let token = '';
export const setToken = (t: string) => { token = t; };

async function req<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', keepalive = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method, keepalive,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(0, 'offline', 'No connection. Check your internet and try again.');
  }
  let data: any = null;
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || 'error', data?.message || 'Something went wrong. Please try again.');
  return data as T;
}

export const api = {
  enter: (b: { name: string; email: string; adult: boolean; terms: string; turnstile?: string; device: string }) =>
    req<{ token: string; me: Me }>('/api/enter', b),
  me: () => req<Me>('/api/me'),
  /** force: end a run still in progress on another device or tab (the server asks first with run_in_progress). */
  start: (force = false) => req<{ runId: string; seed: string; hist: History; rules: number }>('/api/runs/start', force ? { force: true } : {}),
  finish: (runId: string, b: { moves: Move[]; steps: number; ended: 'crash' | 'quit' | 'reload'; claimed: number }) =>
    req<{ run: ServerRun; me: Me; mismatch: boolean; counted?: boolean; why?: 'late' | 'too_fast' | null; replaced?: boolean }>(`/api/runs/${encodeURIComponent(runId)}/finish`, b),
  /** Progress of a run still being played, so it counts as far as it got if it's never finished. keepalive: also when the page is closing. */
  checkpoint: (runId: string, b: { moves: Move[]; steps: number }, keepalive = false) =>
    req<{ ok: boolean; saved: boolean }>(`/api/runs/${encodeURIComponent(runId)}/checkpoint`, b, 'POST', keepalive),
  leaderboard: () => req<Board>('/api/leaderboard'),
};
