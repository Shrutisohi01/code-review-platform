import { parseDataset, type RawCase } from "./loader";

/**
 * Hand-written evaluation set: 13 matched buggy/fixed pairs, 6 clean controls and 3 longer files with
 * one defect each (to test localisation across regions). Defects are marked with "§§<category>".
 * It is synthetic and written by the same people who built the review tool, so it measures the tool
 * on textbook cases. It says little about real-world code. See README section 21.
 */
const RAW: RawCase[] = [
  // ---------------------------------------------------------------- security
  {
    id: "sec-sqli-buggy", pair: "sec-sqli", role: "buggy", path: "users.ts",
    code: `
import type { Db } from "./db";

export interface User {
  id: number;
  name: string;
  email: string;
}

export async function findUserByEmail(db: Db, email: string): Promise<User | null> {
  const sql = "SELECT id, name, email FROM users WHERE email = '" + email + "'"; §§security
  const rows = await db.query(sql);
  return rows[0] ?? null;
}
`,
  },
  {
    id: "sec-sqli-fixed", pair: "sec-sqli", role: "fixed", path: "users.ts",
    code: `
import type { Db } from "./db";

export interface User {
  id: number;
  name: string;
  email: string;
}

export async function findUserByEmail(db: Db, email: string): Promise<User | null> {
  const sql = "SELECT id, name, email FROM users WHERE email = $1";
  const rows = await db.query(sql, [email]);
  return rows[0] ?? null;
}
`,
  },
  {
    id: "sec-secret-buggy", pair: "sec-secret", role: "buggy", path: "payments.py",
    code: `
import requests

API_BASE = "https://api.payments.example.com/v2"
API_KEY = "prod-payments-key-7f3a9c1e5b2d48a6"  §§security


def create_charge(amount_cents: int, customer_id: str) -> dict:
    resp = requests.post(
        API_BASE + "/charges",
        headers={"Authorization": "Bearer " + API_KEY},
        json={"amount": amount_cents, "customer": customer_id},
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()
`,
  },
  {
    id: "sec-secret-fixed", pair: "sec-secret", role: "fixed", path: "payments.py",
    code: `
import os

import requests

API_BASE = "https://api.payments.example.com/v2"
API_KEY = os.environ["PAYMENTS_API_KEY"]


def create_charge(amount_cents: int, customer_id: str) -> dict:
    resp = requests.post(
        API_BASE + "/charges",
        headers={"Authorization": "Bearer " + API_KEY},
        json={"amount": amount_cents, "customer": customer_id},
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()
`,
  },
  {
    id: "sec-path-buggy", pair: "sec-path", role: "buggy", path: "download.ts",
    code: `
import { readFile } from "node:fs/promises";
import path from "node:path";

const UPLOAD_DIR = "/srv/app/uploads";

export async function readUpload(name: string): Promise<Buffer> {
  const file = path.join(UPLOAD_DIR, name); §§security
  return readFile(file);
}
`,
  },
  {
    id: "sec-path-fixed", pair: "sec-path", role: "fixed", path: "download.ts",
    code: `
import { readFile } from "node:fs/promises";
import path from "node:path";

const UPLOAD_DIR = "/srv/app/uploads";

export async function readUpload(name: string): Promise<Buffer> {
  const file = path.resolve(UPLOAD_DIR, name);
  if (!file.startsWith(UPLOAD_DIR + path.sep)) throw new Error("invalid file name");
  return readFile(file);
}
`,
  },
  {
    id: "sec-pickle-buggy", pair: "sec-pickle", role: "buggy", path: "session.py",
    code: `
import base64
import pickle

from flask import Flask, request

app = Flask(__name__)


@app.route("/restore", methods=["POST"])
def restore_session():
    blob = base64.b64decode(request.form["session"])
    state = pickle.loads(blob)  §§security
    return {"user": state.get("user"), "cart": state.get("cart", [])}
`,
  },
  {
    id: "sec-pickle-fixed", pair: "sec-pickle", role: "fixed", path: "session.py",
    code: `
import base64
import json

from flask import Flask, request

app = Flask(__name__)


@app.route("/restore", methods=["POST"])
def restore_session():
    blob = base64.b64decode(request.form["session"])
    state = json.loads(blob)
    return {"user": state.get("user"), "cart": state.get("cart", [])}
`,
  },
  {
    id: "sec-authz-buggy", pair: "sec-authz", role: "buggy", path: "admin.js",
    code: `
const express = require("express");
const { deleteUser } = require("./users");

const router = express.Router();

router.delete("/admin/users/:id", async (req, res) => {
  await deleteUser(req.params.id); §§security
  res.status(204).end();
});

module.exports = router;
`,
  },
  {
    id: "sec-authz-fixed", pair: "sec-authz", role: "fixed", path: "admin.js",
    code: `
const express = require("express");
const { deleteUser } = require("./users");

const router = express.Router();

router.delete("/admin/users/:id", async (req, res) => {
  if (!req.user || req.user.role !== "admin") return res.status(403).end();
  await deleteUser(req.params.id);
  res.status(204).end();
});

module.exports = router;
`,
  },
  // --------------------------------------------------------------------- bug
  {
    id: "bug-offbyone-buggy", pair: "bug-offbyone", role: "buggy", path: "stats.ts",
    code: `
export function average(values: number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (let i = 0; i <= values.length; i++) { §§bug
    total += values[i];
  }
  return total / values.length;
}
`,
  },
  {
    id: "bug-offbyone-fixed", pair: "bug-offbyone", role: "fixed", path: "stats.ts",
    code: `
export function average(values: number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    total += values[i];
  }
  return total / values.length;
}
`,
  },
  {
    id: "bug-null-buggy", pair: "bug-null", role: "buggy", path: "greeting.ts",
    code: `
interface Profile {
  displayName?: string;
}

interface Account {
  id: string;
  profile?: Profile;
}

export function greeting(account: Account): string {
  return "Hello, " + account.profile.displayName + "!"; §§bug
}
`,
  },
  {
    id: "bug-null-fixed", pair: "bug-null", role: "fixed", path: "greeting.ts",
    code: `
interface Profile {
  displayName?: string;
}

interface Account {
  id: string;
  profile?: Profile;
}

export function greeting(account: Account): string {
  return "Hello, " + (account.profile?.displayName ?? "there") + "!";
}
`,
  },
  {
    id: "bug-await-buggy", pair: "bug-await", role: "buggy", path: "cart.ts",
    code: `
interface Item {
  sku: string;
  price: number;
}

async function loadItems(cartId: string): Promise<Item[]> {
  const res = await fetch("/api/carts/" + cartId + "/items");
  return res.json();
}

export async function cartTotal(cartId: string): Promise<number> {
  const items = loadItems(cartId); §§bug
  return items.reduce((sum, item) => sum + item.price, 0);
}
`,
  },
  {
    id: "bug-await-fixed", pair: "bug-await", role: "fixed", path: "cart.ts",
    code: `
interface Item {
  sku: string;
  price: number;
}

async function loadItems(cartId: string): Promise<Item[]> {
  const res = await fetch("/api/carts/" + cartId + "/items");
  return res.json();
}

export async function cartTotal(cartId: string): Promise<number> {
  const items = await loadItems(cartId);
  return items.reduce((sum, item) => sum + item.price, 0);
}
`,
  },
  {
    id: "bug-goerr-buggy", pair: "bug-goerr", role: "buggy", path: "config.go",
    code: `
package config

import (
	"encoding/json"
	"os"
)

type Config struct {
	Port int    \`json:"port"\`
	Host string \`json:"host"\`
}

func Load(path string) *Config {
	data, _ := os.ReadFile(path) §§bug
	var cfg Config
	_ = json.Unmarshal(data, &cfg) §§bug
	return &cfg
}
`,
  },
  {
    id: "bug-goerr-fixed", pair: "bug-goerr", role: "fixed", path: "config.go",
    code: `
package config

import (
	"encoding/json"
	"os"
)

type Config struct {
	Port int    \`json:"port"\`
	Host string \`json:"host"\`
}

func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}
`,
  },
  // ------------------------------------------------------------- performance
  {
    id: "perf-nplus1-buggy", pair: "perf-nplus1", role: "buggy", path: "orders.ts",
    code: `
import type { Db } from "./db";

export async function ordersWithCustomers(db: Db, orderIds: number[]) {
  const result = [];
  for (const id of orderIds) {
    const order = await db.query("SELECT * FROM orders WHERE id = $1", [id]); §§performance
    const customer = await db.query("SELECT * FROM customers WHERE id = $1", [order[0].customerId]); §§performance
    result.push({ order: order[0], customer: customer[0] });
  }
  return result;
}
`,
  },
  {
    id: "perf-nplus1-fixed", pair: "perf-nplus1", role: "fixed", path: "orders.ts",
    code: `
import type { Db } from "./db";

export async function ordersWithCustomers(db: Db, orderIds: number[]) {
  const rows = await db.query(
    "SELECT o.*, c.name AS customer_name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1)",
    [orderIds],
  );
  return rows.map((row) => ({ order: row, customer: { name: row.customer_name } }));
}
`,
  },
  {
    id: "perf-quadratic-buggy", pair: "perf-quadratic", role: "buggy", path: "dedupe.py",
    code: `
def unique_emails(emails: list[str]) -> list[str]:
    seen: list[str] = []
    for email in emails:
        normalized = email.strip().lower()
        if normalized not in seen:  §§performance
            seen.append(normalized)
    return seen
`,
  },
  {
    id: "perf-quadratic-fixed", pair: "perf-quadratic", role: "fixed", path: "dedupe.py",
    code: `
def unique_emails(emails: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for email in emails:
        normalized = email.strip().lower()
        if normalized not in seen:
            seen.add(normalized)
            result.append(normalized)
    return result
`,
  },
  // --------------------------------------------------------- maintainability
  {
    id: "maint-dup-buggy", pair: "maint-dup", role: "buggy", path: "prices.ts",
    code: `
export function retailPrice(base: number, taxRate: number): number {
  const withTax = base + base * taxRate; §§maintainability
  return Math.round(withTax * 100) / 100; §§maintainability
}

export function wholesalePrice(base: number, taxRate: number): number {
  const withTax = base * 0.8 + base * 0.8 * taxRate; §§maintainability
  return Math.round(withTax * 100) / 100; §§maintainability
}

export function clearancePrice(base: number, taxRate: number): number {
  const withTax = base * 0.5 + base * 0.5 * taxRate; §§maintainability
  return Math.round(withTax * 100) / 100; §§maintainability
}
`,
  },
  {
    id: "maint-dup-fixed", pair: "maint-dup", role: "fixed", path: "prices.ts",
    code: `
function priceWithTax(amount: number, taxRate: number): number {
  return Math.round(amount * (1 + taxRate) * 100) / 100;
}

export const retailPrice = (base: number, taxRate: number) => priceWithTax(base, taxRate);
export const wholesalePrice = (base: number, taxRate: number) => priceWithTax(base * 0.8, taxRate);
export const clearancePrice = (base: number, taxRate: number) => priceWithTax(base * 0.5, taxRate);
`,
  },
  {
    id: "maint-swallow-buggy", pair: "maint-swallow", role: "buggy", path: "sync.ts",
    code: `
import { pushToCrm } from "./crm";
import type { Contact } from "./types";

export async function syncContacts(contacts: Contact[]): Promise<void> {
  for (const contact of contacts) {
    try {
      await pushToCrm(contact);
    } catch (e) { §§maintainability
      // ignore
    }
  }
}
`,
  },
  {
    id: "maint-swallow-fixed", pair: "maint-swallow", role: "fixed", path: "sync.ts",
    code: `
import { pushToCrm } from "./crm";
import type { Contact } from "./types";

export async function syncContacts(contacts: Contact[]): Promise<string[]> {
  const failed: string[] = [];
  for (const contact of contacts) {
    try {
      await pushToCrm(contact);
    } catch (e) {
      console.error("CRM sync failed for contact " + contact.id + ": " + String(e));
      failed.push(contact.id);
    }
  }
  return failed;
}
`,
  },
  // ------------------------------------------------------------ clean controls
  {
    id: "clean-debounce", role: "clean", path: "debounce.ts",
    code: `
export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounced = (...args: A) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return debounced;
}
`,
  },
  {
    id: "clean-lru", role: "clean", path: "lru.ts",
    code: `
export class LruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive integer");
  }

  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as K;
      this.entries.delete(oldest);
    }
  }
}
`,
  },
  {
    id: "clean-retry", role: "clean", path: "retry.ts",
    code: `
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(task: () => Promise<T>, attempts = 3, baseDelayMs = 200): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await sleep(baseDelayMs * 2 ** attempt);
    }
  }
  throw lastError;
}
`,
  },
  {
    id: "clean-csv", role: "clean", path: "csvsum.py",
    code: `
import csv
from decimal import Decimal, InvalidOperation


def sum_column(path: str, column: str) -> Decimal:
    total = Decimal("0")
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None or column not in reader.fieldnames:
            raise ValueError("missing column: " + column)
        for line_number, row in enumerate(reader, start=2):
            try:
                total += Decimal(row[column])
            except InvalidOperation as exc:
                raise ValueError("invalid number on line " + str(line_number)) from exc
    return total
`,
  },
  {
    id: "clean-slugify", role: "clean", path: "slug.ts",
    code: `
export function slugify(input: string, maxLength = 60): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLength).replace(/-+$/g, "");
}
`,
  },
  {
    id: "clean-validate", role: "clean", path: "settings.ts",
    code: `
export interface Settings {
  port: number;
  host: string;
}

export function parseSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null) throw new TypeError("settings must be an object");
  const { port, host } = raw as Record<string, unknown>;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError("port must be an integer between 1 and 65535");
  }
  if (typeof host !== "string" || host.length === 0) throw new TypeError("host must be a non-empty string");
  return { port, host };
}
`,
  },
  // ---------------------------------------- longer files: localisation (one defect each)
  {
    id: "long-sql-service", role: "buggy", path: "orders-service.ts",
    code: `
import type { Db } from "./db";
import { logger } from "./logger";

export interface Order {
  id: number;
  customerId: number;
  status: "open" | "paid" | "shipped";
  totalCents: number;
}

const PAGE_SIZE = 50;

function clampPage(page: number): number {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.floor(page);
}

export class OrdersService {
  constructor(private readonly db: Db) {}

  async get(id: number): Promise<Order | null> {
    const rows = await this.db.query("SELECT * FROM orders WHERE id = $1", [id]);
    return rows[0] ?? null;
  }

  async listForCustomer(customerId: number, page = 1): Promise<Order[]> {
    const offset = (clampPage(page) - 1) * PAGE_SIZE;
    return this.db.query(
      "SELECT * FROM orders WHERE customer_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3",
      [customerId, PAGE_SIZE, offset],
    );
  }

  async markPaid(id: number): Promise<void> {
    const result = await this.db.query("UPDATE orders SET status = 'paid' WHERE id = $1 AND status = 'open'", [id]);
    if (result.rowCount === 0) logger.warn("order " + id + " was not open");
  }

  async searchByStatus(status: string): Promise<Order[]> {
    const sql = "SELECT * FROM orders WHERE status = '" + status + "' ORDER BY id DESC"; §§security
    return this.db.query(sql);
  }

  async totalForCustomer(customerId: number): Promise<number> {
    const rows = await this.db.query("SELECT COALESCE(SUM(total_cents), 0) AS total FROM orders WHERE customer_id = $1", [customerId]);
    return Number(rows[0].total);
  }

  async cancel(id: number): Promise<boolean> {
    const result = await this.db.query("DELETE FROM orders WHERE id = $1 AND status = 'open'", [id]);
    return result.rowCount > 0;
  }

  async count(): Promise<number> {
    const rows = await this.db.query("SELECT COUNT(*) AS n FROM orders");
    return Number(rows[0].n);
  }
}
`,
  },
  {
    id: "long-pagination", role: "buggy", path: "pagination.py",
    code: `
from dataclasses import dataclass
from typing import Generic, Sequence, TypeVar

T = TypeVar("T")

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


@dataclass(frozen=True)
class Page(Generic[T]):
    items: Sequence[T]
    page: int
    page_size: int
    total: int

    @property
    def has_next(self) -> bool:
        return self.page * self.page_size < self.total

    @property
    def has_previous(self) -> bool:
        return self.page > 1


def normalize_page_size(page_size: int | None) -> int:
    if page_size is None:
        return DEFAULT_PAGE_SIZE
    return max(1, min(page_size, MAX_PAGE_SIZE))


def normalize_page(page: int | None) -> int:
    if page is None or page < 1:
        return 1
    return page


def paginate(items: Sequence[T], page: int | None = None, page_size: int | None = None) -> Page[T]:
    size = normalize_page_size(page_size)
    number = normalize_page(page)
    start = (number - 1) * size
    end = start + size - 1  §§bug
    return Page(items=items[start:end], page=number, page_size=size, total=len(items))


def page_numbers(total: int, page_size: int) -> list[int]:
    if total <= 0:
        return [1]
    count = (total + page_size - 1) // page_size
    return list(range(1, count + 1))


def describe(page: Page[T]) -> str:
    first = (page.page - 1) * page.page_size + 1
    last = first + len(page.items) - 1
    if not page.items:
        return "no results"
    return "showing " + str(first) + "-" + str(last) + " of " + str(page.total)
`,
  },
  {
    id: "long-mailer", role: "buggy", path: "mailer.ts",
    code: `
import { createTransport } from "nodemailer";
import { logger } from "./logger";

export interface Message {
  to: string;
  subject: string;
  text: string;
}

const FROM = "no-reply@shop.example.com";
const MAX_SUBJECT = 120;
const SMTP_HOST = "smtp.mail.example.com";

const SMTP_PASSWORD = "Tr0ub4dor&3-prod-smtp-secret"; §§security

const transport = createTransport({
  host: SMTP_HOST,
  port: 587,
  secure: false,
  auth: { user: "mailer", pass: SMTP_PASSWORD },
});

function sanitizeSubject(subject: string): string {
  return subject.replace(/[\\r\\n]+/g, " ").slice(0, MAX_SUBJECT);
}

function isEmail(value: string): boolean {
  return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value);
}

export async function send(message: Message): Promise<void> {
  if (!isEmail(message.to)) throw new Error("invalid recipient");
  await transport.sendMail({
    from: FROM,
    to: message.to,
    subject: sanitizeSubject(message.subject),
    text: message.text,
  });
  logger.info("mail sent to " + message.to);
}

export async function sendWelcome(to: string, name: string): Promise<void> {
  await send({ to, subject: "Welcome", text: "Hi " + name + ", thanks for signing up." });
}

export async function sendReceipt(to: string, orderId: number, totalCents: number): Promise<void> {
  const total = (totalCents / 100).toFixed(2);
  await send({ to, subject: "Receipt for order " + orderId, text: "Total charged: " + total });
}
`,
  },
];

export const DATASET = parseDataset(RAW);
