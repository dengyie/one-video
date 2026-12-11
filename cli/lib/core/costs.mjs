import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { readJson, UserError, writeJson } from "./project.mjs";

export const costLedgerPath = (root) => join(root, "plan", "costs.json");
const SCALE = 1_000_000;

export const fishRelayCost = (model) => model === "s3-pro" ? "paid" : "unknown";

function usd(value, label, positive = false) {
  const amount = Math.round(value * SCALE);
  if (typeof value !== "number" || !Number.isSafeInteger(amount) || value !== amount / SCALE || amount < Number(positive)) {
    throw new UserError(`${label}: expected ${positive ? "a positive" : "a nonnegative"} USD amount with at most six decimal places`);
  }
  return amount;
}

function costEstimate(policy, key) {
  if (!policy || typeof policy !== "object") throw new UserError("restore the project cost policy before using a metered provider");
  const budget = usd(policy.budgetUsd, "cost.budgetUsd");
  const threshold = usd(policy.approvalThresholdUsd ?? 0.5, "cost.approvalThresholdUsd");
  const rate = policy.ratesUsd?.[key];
  if (rate === undefined) throw new UserError(`no cost estimate for ${key}; set cost.ratesUsd["${key}"]`);
  const estimate = usd(rate, `cost.ratesUsd["${key}"]`, true);
  const approval = usd(policy.approvalsUsd?.[key] ?? 0, `cost.approvalsUsd["${key}"]`);
  if (estimate > threshold && estimate > approval) throw new UserError(`${key} ($${rate}) exceeds the approval threshold; set cost.approvalsUsd["${key}"] to the approved amount`);
  return { budget, estimate, rate };
}

function readLedger(path) {
  const ledger = readJson(path, { version: 1, currency: "USD", operations: {} });
  if (ledger?.version !== 1 || ledger.currency !== "USD" || !ledger.operations ||
      typeof ledger.operations !== "object" || Array.isArray(ledger.operations)) {
    throw new UserError("invalid cost ledger: plan/costs.json");
  }
  return ledger;
}

function checkBudget(operations, key, { budget, estimate, rate }) {
  const used = Object.values(operations).reduce((total, entry) => {
    if (!entry || !["reserved", "completed", "uncertain", "released"].includes(entry.status)) throw new UserError("invalid operation in plan/costs.json");
    return total + usd(entry.status === "reserved" ? entry.estimateUsd : entry.chargedUsd, "plan/costs.json");
  }, 0);
  if (estimate > budget - used) throw new UserError(`${key} ($${rate}) exceeds the remaining project budget ($${Math.max(0, budget - used) / SCALE})`);
}

export function costPermission({ root, config }, key) {
  try {
    const estimate = costEstimate(config.cost, key);
    checkBudget(readLedger(costLedgerPath(root)).operations, key, estimate);
    return { capability: key, status: "authorized", estimateUsd: estimate.rate };
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return { capability: key, status: "blocked", reason: error.message };
  }
}

export function projectCosts({ root, config }) {
  const path = costLedgerPath(root);
  const policy = config.cost;
  if (policy === undefined && !existsSync(path)) return null;
  const lock = join(dirname(path), ".costs.lock");

  async function update(change) {
    mkdirSync(dirname(path), { recursive: true });
    for (let attempt = 0; ; attempt++) {
      try { mkdirSync(lock); break; } catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (attempt === 39) throw new UserError("plan/.costs.lock is busy; if no OneVideo process is running, remove the stale lock directory");
        await setTimeout(25);
      }
    }
    try {
      const ledger = readLedger(path);
      const result = change(ledger.operations);
      writeJson(path, ledger);
      return result;
    } finally { rmdirSync(lock); }
  }

  return {
    async reserve(key) {
      const estimate = costEstimate(policy, key);
      return update((operations) => {
        checkBudget(operations, key, estimate);
        const id = randomUUID();
        operations[id] = { key, status: "reserved", estimateUsd: estimate.rate, startedAt: new Date().toISOString() };
        return id;
      });
    },
    async reconcile(id, { failed = false, actualUsd, notSent = false } = {}) {
      await update((operations) => {
        const entry = operations[id];
        if (entry?.status !== "reserved") throw new UserError(`no pending reservation ${id} in plan/costs.json`);
        if (actualUsd !== undefined) usd(actualUsd, "actualUsd");
        Object.assign(entry, { status: notSent ? "released" : failed ? "uncertain" : "completed",
          chargedUsd: notSent ? 0 : actualUsd ?? entry.estimateUsd,
          basis: notSent || actualUsd !== undefined ? "actual" : "estimate", finishedAt: new Date().toISOString() });
      });
    },
  };
}

export function meteredRequest(costs, capability, send) {
  if (!costs) return send;
  return async (url, options) => {
    const id = await costs.reserve(`${capability}/${options.json.model ?? options.headers?.model}`);
    let result;
    try {
      result = await send(url, { ...options, retries: 0, followRedirects: false, metered: true });
    } catch (error) {
      await costs.reconcile(id, { failed: true, notSent: error.notSent === true });
      throw error;
    }
    await costs.reconcile(id);
    return result;
  };
}
