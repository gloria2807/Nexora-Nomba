import express from "express";
import { PrismaClient } from "@prisma/client";
import { nombaService } from "./nombaService";
import { ledgerEngine } from "./ledgerService";
import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";
import { z } from "zod";

const prisma = new PrismaClient();
const publicApi = express.Router();

// Error Format
const errorFormat = (res, statusCode, code, message) => {
  return res.status(statusCode).json({
    error: {
      code,
      message,
    },
  });
};

// Rate Limiting Mock (In-Memory for hackathon)
const rateLimits = new Map();
const RATE_LIMIT = 100;
const RATE_LIMIT_WINDOW_MS = 60000;

// Middleware for public API auth & rate limiting
const requireApiKey = async (req, res, next) => {
  const authHeader = req.headers["authorization"];

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return errorFormat(
      res,
      401,
      "UNAUTHORIZED",
      "Missing or invalid Authorization header"
    );
  }

  const apiKey = authHeader.substring(7);

  // Check Rate Limit
  const now = Date.now();
  let rl =
    rateLimits.get(apiKey) || {
      count: 0,
      resetTime: now + RATE_LIMIT_WINDOW_MS,
    };

  if (now > rl.resetTime) {
    rl = {
      count: 0,
      resetTime: now + RATE_LIMIT_WINDOW_MS,
    };
  }

  if (rl.count >= RATE_LIMIT) {
    return errorFormat(
      res,
      429,
      "RATE_LIMIT_EXCEEDED",
      "Too many requests, please try again later."
    );
  }

  rl.count++;
  rateLimits.set(apiKey, rl);

  const user = await prisma.user.findUnique({
    where: { apiKey },
  });

  if (!user) {
    return errorFormat(res, 401, "UNAUTHORIZED", "Invalid API Key");
  }

  req.apiUser = user;

  // Idempotency Headers
  const idempotencyKey = req.headers["x-idempotency-key"];

  if (idempotencyKey) {
    // Basic idempotency check can be added here
    req.idempotencyKey = idempotencyKey;
  }

  next();
};

publicApi.use(requireApiKey);

// ---------------------------------------------------------
// PUBLIC REST API
// ---------------------------------------------------------

/**
 * Get Virtual Accounts
 */
publicApi.get("/v1/virtual-accounts", async (req, res) => {
  const user = req.apiUser;

  const accounts = await prisma.virtualAccount.findMany({
    where: { userId: user.id },
    include: { customer: true },
  });

  res.json({ data: accounts });
});

/**
 * Provision a Virtual Account
 */
publicApi.post("/v1/virtual-accounts", async (req, res) => {
  const user = req.apiUser;
  const idempotencyKey = req.idempotencyKey || uuidv4();

  try {
    const { accountName, bvn, email, phone } = req.body;

    const accountRef = `va_${uuidv4()}`;

    // Provision via Nomba
    const nombaResponse = await nombaService.createVirtualAccount({
      accountRef,
      accountName,
      bvn,
      email,
      phoneNumber: phone,
    });

    const nombaData = nombaResponse.data || {};

    const accountNumber =
      nombaData.accountNumber ||
      Math.floor(1000000000 + Math.random() * 9000000000).toString();

    const account = await prisma.virtualAccount.create({
      data: {
        userId: user.id,
        accountName,
        accountNumber,
        bankName: nombaData.bankName || "Nomba Microfinance Bank",
        reference: accountRef,
      },
    });

    res.status(201).json({ data: account });
  } catch (err) {
    return errorFormat(res, 500, "PROVISIONING_FAILED", err.message);
  }
});

/**
 * Get Transactions
 */
publicApi.get("/v1/transactions", async (req, res) => {
  const user = req.apiUser;

  // Retrieve user's virtual accounts to fetch their transactions
  const accounts = await prisma.virtualAccount.findMany({
    where: { userId: user.id },
  });

  const accountIds = accounts.map((a) => a.id);

  const transactions = await prisma.transaction.findMany({
    where: {
      virtualAccountId: {
        in: accountIds,
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  res.json({ data: transactions });
});

/**
 * Create a Transfer
 */
publicApi.post("/v1/transfers", async (req, res) => {
  const user = req.apiUser;
  const idempotencyKey = req.idempotencyKey || uuidv4();

  const schema = z.object({
    amount: z.number().positive(),
    destinationAccount: z.string(),
    bankCode: z.string(),
    narration: z.string().optional(),
  });

  try {
    const payload = schema.parse(req.body);

    if (user.merchantBalance < payload.amount) {
      return errorFormat(
        res,
        400,
        "INSUFFICIENT_FUNDS",
        "Insufficient wallet balance."
      );
    }

    // Debit local ledger
    const accountRef = `trf_${uuidv4()}`;

    await ledgerEngine.recordMerchantDebit(
      user.id,
      payload.amount,
      `API Transfer to ${payload.destinationAccount}`,
      accountRef
    );

    // Dispatch to Nomba
    await nombaService.transferBank({
      amount: payload.amount,
      accountRef,
      destinationAccount: payload.destinationAccount,
      bankCode: payload.bankCode,
      narration: payload.narration,
    });

    res.status(201).json({
      data: {
        reference: accountRef,
        status: "PROCESSING",
        amount: payload.amount,
        destinationAccount: payload.destinationAccount,
      },
    });
  } catch (err) {
    if (err.errors) {
      return errorFormat(
        res,
        400,
        "VALIDATION_ERROR",
        err.errors.map((e) => e.message).join(", ")
      );
    }

    return errorFormat(res, 500, "TRANSFER_FAILED", err.message);
  }
});

/**
 * Manage Webhook Subscriptions
 */
publicApi.post("/v1/webhooks", async (req, res) => {
  const user = req.apiUser;

  try {
    const { url, events } = req.body;

    const secret = crypto.randomBytes(32).toString("hex");

    const sub = await prisma.webhookSubscription.create({
      data: {
        url,
        secret,
        events: JSON.stringify(events || []),
        userId: user.id,
      },
    });

    res.status(201).json({ data: sub });
  } catch (err) {
    return errorFormat(res, 500, "SERVER_ERROR", err.message);
  }
});

publicApi.get("/v1/webhooks", async (req, res) => {
  const user = req.apiUser;

  const subs = await prisma.webhookSubscription.findMany({
    where: {
      userId: user.id,
    },
  });

  res.json({ data: subs });
});

export { publicApi };