import express from "express";
import path from "path";
import cors from "cors";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import { PrismaClient } from "@prisma/client";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import { nombaService } from "./nombaService";
import { reconciliationService } from "./reconciliationService";
import { ledgerEngine } from "./ledgerService";
import { publicApi } from "./publicApi";

const prisma = new PrismaClient();
const app = express();
const PORT = 5173;

app.use("/api/webhook/nomba", express.raw({ type: "application/json" }));
app.use(cors());
app.use(express.json());

app.use("/api/public", publicApi);

async function getAuthenticatedUser(req) {
  const authHeader = req.headers.authorization || req.headers["x-api-key"];
  let user;
  
  if (authHeader && typeof authHeader === 'string') {
    const key = authHeader.replace("Bearer ", "");
    user = await prisma.user.findUnique({ where: { apiKey: key } });
  }

  if (!user) {
    user = await prisma.user.findFirst();
    if (!user) {
      user = await prisma.user.create({
        data: {
          name: "Nexora Business",
          email: "merchant@nexora.io",
        },
      });
    }
  }
  return user;
}

const requireAuth = async (req, res, next) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    (req).user = user;
    next();
  } catch (error) {
    res.status(500).json({ error: "Auth error" });
  }
};

const customerSchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().email(),
  phone: z.string(),
  bvn: z.string().optional(),
});

const accountSchema = z.object({
  customerId: z.string().optional(),
  accountName: z.string(),
  bankName: z.string().default("Nomba Bank"),
});

const invoiceSchema = z.object({
  customerId: z.string(),
  amount: z.number().positive(),
  dueDate: z.string(),
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json((req).user);
});

app.post("/api/customers", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const data = customerSchema.parse(req.body);
    const kycTier = data.bvn ? 2 : 1; 
    const customer = await prisma.customer.create({
      data: { ...data, userId: user.id, kycTier },
    });
    res.json(customer);
  } catch (error) {
    res.status(400).json({ error: error.message || "Invalid input" });
  }
});

app.get("/api/customers", requireAuth, async (req, res) => {
  const user = (req).user;
  const customers = await prisma.customer.findMany({ where: { userId: user.id } });
  res.json(customers);
});

app.put("/api/customers/:id", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const { id } = req.params;
    const data = req.body;
    
    const updateData = {};
    if (data.firstName) updateData.firstName = data.firstName;
    if (data.lastName) updateData.lastName = data.lastName;
    if (data.bvn) {
      updateData.bvn = data.bvn;
      updateData.kycTier = 2;
    }

    const customer = await prisma.customer.update({
      where: { id, userId: user.id },
      data: updateData,
    });
    res.json(customer);
  } catch (error) {
    res.status(400).json({ error: "Update failed" });
  }
});

app.post("/api/accounts", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const data = accountSchema.parse(req.body);

    const mockReference = `nomb_va_${uuidv4().replace(/-/g, '')}`;

    let customer = null;
    if (data.customerId) {
      customer = await prisma.customer.findUnique({ where: { id: data.customerId } });
    }

    let nombaResponse;
    try {
      nombaResponse = await nombaService.createVirtualAccount({
        accountRef: mockReference,
        accountName: data.accountName,
        bvn: customer?.bvn || undefined,
        email: customer?.email || undefined,
        phoneNumber: customer?.phone || undefined
      });
    } catch (nombaError) {
      return res.status(500).json({ error: `Nomba Provisioning Failed: ${nombaError.message}` });
    }

    const account = await prisma.virtualAccount.create({
      data: {
        userId: user.id,
        customerId: data.customerId,
        accountNumber: nombaResponse.data.accountNumber,
        accountName: nombaResponse.data.accountName,
        bankName: nombaResponse.data.bankName,
        reference: nombaResponse.data.accountRef || mockReference,
      },
    });

    res.json(account);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/accounts", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const accounts = await prisma.virtualAccount.findMany({
      where: { userId: user.id },
      include: {
        customer: true,
        _count: { select: { transactions: true } }
      },
      orderBy: { createdAt: "desc" }
    });

    const accountsWithBalance = await Promise.all(
      accounts.map(async (acc) => {
        const lastEntry = await prisma.ledgerEntry.findFirst({
          where: { virtualAccountId: acc.id },
          orderBy: { createdAt: "desc" },
        });
        return { ...acc, balance: lastEntry?.balanceAfter || 0 };
      })
    );

    res.json(accountsWithBalance);
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

app.delete("/api/accounts/:id", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const { id } = req.params;
    
    const account = await prisma.virtualAccount.update({
      where: { id, userId: user.id },
      data: { status: "CLOSED" }
    });
    res.json({ message: "Account closed", account });
  } catch (error) {
    res.status(400).json({ error: "Failed to close account" });
  }
});

app.post("/api/invoices", requireAuth, async (req, res) => {
  try {
    const data = invoiceSchema.parse(req.body);
    const invoice = await prisma.invoice.create({
      data: {
        ...data,
        reference: `inv_${uuidv4()}`,
        dueDate: new Date(data.dueDate),
      },
    });
    res.json(invoice);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/invoices", requireAuth, async (req, res) => {
  const invoices = await prisma.invoice.findMany({
    include: { customer: true },
    orderBy: { createdAt: 'desc' }
  });
  res.json(invoices);
});

app.post("/api/webhook/nomba", async (req, res) => {
  try {
    const signature = req.headers["x-nomba-signature"];
    const rawBody = req.body;
    let payload;
    
    if (Buffer.isBuffer(rawBody)) {
      payload = JSON.parse(rawBody.toString("utf8"));
      const isValid = nombaService.verifySignature(rawBody, signature);
      if (!isValid) {
         return res.status(401).send("Invalid Signature");
      }
    } else {
      payload = rawBody;
    }

    const { event, data } = payload;
    const eventId = payload.eventId || data?.transactionReference || uuidv4();

    const existingLog = await prisma.webhookLog.findUnique({ where: { eventId } });
    if (existingLog) {
      res.status(200).send("Already processed");
      return;
    }

    await prisma.webhookLog.create({
      data: { eventId, eventType: event || 'unknown', payload: JSON.stringify(payload) }
    });

    if (event === "transfer.success") {
      const { amount, accountReference, transactionReference } = data;
      const transferAmount = parseFloat(amount);

      const account = await prisma.virtualAccount.findUnique({
        where: { reference: accountReference },
      });

      if (!account) {
        await prisma.exception.create({
          data: { type: "MISDIRECTED", reference: transactionReference, details: `Account ref ${accountReference} not found for amount ${amount}` }
        });
        res.status(200).send("OK");
        return;
      }

      if (account.status === "CLOSED") {
        await prisma.exception.create({
          data: { type: "CLOSED_ACCOUNT", reference: transactionReference, details: `Payment to closed account ${account.accountNumber}` }
        });
        res.status(200).send("OK");
        return;
      }

      const transaction = await prisma.transaction.create({
        data: {
          virtualAccountId: account.id,
          amount: transferAmount,
          reference: transactionReference || uuidv4(),
          senderName: data.senderName,
          senderAccount: data.senderAccountNumber,
          narration: data.narration,
        },
      });

      // Use Ledger Engine for both Virtual Account and Merchant Wallet updates
      await ledgerEngine.recordVirtualAccountCredit(
        account.id, 
        transferAmount, 
        transactionReference || transaction.id, 
        `Transfer received: ${transactionReference}`
      );

      // Call the robust reconciliation engine
      await reconciliationService.reconcileTransaction(transaction.id);
    }

    await prisma.webhookLog.update({
      where: { eventId },
      data: { processed: true }
    });

    res.status(200).send("OK");
  } catch (error) {
    console.error("Webhook processing error:", error);
    res.status(500).send("Internal Server Error");
  }
});

app.get("/api/transactions/:reference/requery", requireAuth, async (req, res) => {
  try {
    const { reference } = req.params;
    const response = await nombaService.requeryTransaction(reference);
    res.json(response);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/simulate-transfer", async (req, res) => {
  try {
    const { accountReference, amount } = req.body;
    
    const mockPayload = {
      event: "transfer.success",
      eventId: `sim_${uuidv4()}`,
      data: {
        amount: amount.toString(),
        accountReference,
        transactionReference: `tx_${uuidv4()}`
      }
    };

    await fetch(`http://127.0.0.1:${PORT}/api/webhook/nomba`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mockPayload)
    });

    res.json({ success: true, message: "Simulation triggered" });
  } catch (error) {
    res.status(500).json({ error: "Simulation failed" });
  }
});

app.get("/api/transactions/sync", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const accounts = await prisma.virtualAccount.findMany({ where: { userId: user.id } });
    
    let syncedCount = 0;
    
    for (const account of accounts) {
      try {
        const response = await nombaService.fetchTransactions(account.reference); // assuming reference is the ID Nomba uses
        const transactions = response.data || [];
        
        for (const tx of transactions) {
          const exists = await prisma.transaction.findUnique({ where: { reference: tx.transactionReference } });
          if (!exists) {
            // Trigger webhook logic manually (Polling Fallback)
            const mockPayload = {
              event: "transfer.success",
              eventId: `poll_${tx.transactionReference}`,
              data: tx
            };
            await fetch(`http://127.0.0.1:${PORT}/api/webhook/nomba`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(mockPayload)
            });
            syncedCount++;
          }
        }
      } catch (err) {
        console.error(`Failed to sync account ${account.id}:`, err);
        // Error handling & retry logic for polling can be enhanced here
      }
    }
    
    res.json({ success: true, message: `Synced ${syncedCount} transactions` });
  } catch (error) {
    res.status(500).json({ error: "Sync failed" });
  }
});

app.get("/api/transactions", requireAuth, async (req, res) => {
  const transactions = await prisma.transaction.findMany({
    include: { virtualAccount: true, reconciliation: true },
    orderBy: { createdAt: "desc" }
  });
  res.json(transactions);
});

app.get("/api/ledger/:accountId", requireAuth, async (req, res) => {
  const { accountId } = req.params;
  const entries = await prisma.ledgerEntry.findMany({
    where: { virtualAccountId: accountId },
    orderBy: { createdAt: "desc" }
  });
  res.json(entries);
});

app.get("/api/exceptions", requireAuth, async (req, res) => {
  const exceptions = await prisma.exception.findMany({
    orderBy: { createdAt: "desc" }
  });
  res.json(exceptions);
});

app.get("/api/reconciliation/report", requireAuth, async (req, res) => {
  try {
    const report = await reconciliationService.generateDailyReport();
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: "Failed to generate report" });
  }
});

app.get("/api/audit-logs", requireAuth, async (req, res) => {
  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 100
  });
  res.json(logs);
});

app.get("/api/merchant", requireAuth, async (req, res) => {
  const user = (req).user;
  const merchant = await prisma.user.findUnique({
    where: { id: user.id },
    select: { merchantBalance: true, name: true, email: true }
  });
  res.json(merchant);
});

app.get("/api/merchant/settlements", requireAuth, async (req, res) => {
  const user = (req).user;
  const settlements = await prisma.settlement.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" }
  });
  res.json(settlements);
});

app.get("/api/services", requireAuth, async (req, res) => {
  const user = (req).user;
  const services = await prisma.serviceTransaction.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" }
  });
  res.json(services);
});

app.get("/api/services/pending-approvals", requireAuth, async (req, res) => {
  const user = (req).user;
  const services = await prisma.serviceTransaction.findMany({
    where: { userId: user.id, approvalStatus: "PENDING_APPROVAL" },
    orderBy: { createdAt: "desc" }
  });
  res.json(services);
});

app.post("/api/services/:id/reject", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const { id } = req.params;
    
    const serviceTx = await prisma.serviceTransaction.findUnique({ where: { id, userId: user.id } });
    if (!serviceTx || serviceTx.approvalStatus !== "PENDING_APPROVAL") {
      return res.status(404).json({ error: "Pending transaction not found" });
    }

    // Refund
    await ledgerEngine.recordMerchantCredit(
      user.id,
      serviceTx.amount,
      `Refund: Rejected ${serviceTx.type} to ${serviceTx.destination}`,
      `ref_${uuidv4()}`
    );

    const updated = await prisma.serviceTransaction.update({
      where: { id },
      data: { status: "REJECTED", approvalStatus: "REJECTED" }
    });
    
    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});


app.get("/api/customers/:id", requireAuth, async (req, res) => {
  const customer = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: { virtualAccounts: true, invoices: true }
  });
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  res.json(customer);
});

app.put("/api/exceptions/:id/resolve", requireAuth, async (req, res) => {
  const exception = await prisma.exception.update({
    where: { id: req.params.id },
    data: { resolved: true }
  });
  res.json(exception);
});

const serviceSchema = z.object({
  type: z.enum(["BANK_TRANSFER", "WALLET_TRANSFER", "AIRTIME", "DATA", "CABLE", "ELECTRICITY", "BETTING", "REFUND", "BILL"]),
  amount: z.number().positive(),
  destination: z.string(),
  // Additional optional payload fields for Nomba API specificity
  bankCode: z.string().optional(),
  network: z.string().optional(),
  planCode: z.string().optional(),
  provider: z.string().optional(),
  packageCode: z.string().optional()
});

app.post("/api/services", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const data = serviceSchema.parse(req.body);
    
    // Debit merchant balance
    try {
      await ledgerEngine.recordMerchantDebit(
        user.id,
        data.amount,
        `${data.type} to ${data.destination}`,
        `srv_debit_${uuidv4()}`
      );
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const reference = `srv_${uuidv4()}`;

    // Needs approval if above certain amount, e.g., 500,000 NGN
    const requiresApproval = data.amount > 500000;
    
    if (requiresApproval) {
      const serviceTx = await prisma.serviceTransaction.create({
        data: {
          userId: user.id,
          type: data.type,
          amount: data.amount,
          destination: data.destination,
          status: "PENDING", 
          approvalStatus: "PENDING_APPROVAL",
          reference
        }
      });
      return res.json({ message: "Transaction queued for approval", transaction: serviceTx });
    }

    try {
      const accountRef = "MERCHANT_WALLET"; // Assume merchant operates from a primary reference
      
      switch (data.type) {
        case "BANK_TRANSFER":
          await nombaService.transferBank({
            amount: data.amount,
            accountRef,
            destinationAccount: data.destination,
            bankCode: data.bankCode || "058"
          });
          break;
        case "WALLET_TRANSFER":
          await nombaService.transferWallet({
            amount: data.amount,
            accountRef,
            destinationAccount: data.destination
          });
          break;
        case "AIRTIME":
          await nombaService.vendAirtime({
            amount: data.amount,
            accountRef,
            phoneNumber: data.destination,
            network: data.network || "MTN"
          });
          break;
        case "DATA":
          await nombaService.vendData({
            amount: data.amount,
            accountRef,
            phoneNumber: data.destination,
            network: data.network || "MTN",
            planCode: data.planCode || "1GB_DAILY"
          });
          break;
        case "ELECTRICITY":
          await nombaService.payElectricity({
            amount: data.amount,
            accountRef,
            meterNumber: data.destination,
            provider: data.provider || "IKEDC"
          });
          break;
        case "CABLE":
          await nombaService.payCableTv({
            amount: data.amount,
            accountRef,
            smartCardNumber: data.destination,
            provider: data.provider || "DSTV",
            packageCode: data.packageCode || "COMPACT"
          });
          break;
        case "BETTING":
          await nombaService.payBetting({
            amount: data.amount,
            accountRef,
            customerId: data.destination,
            provider: data.provider || "BET9JA"
          });
          break;
        default:
          console.log(`[Nomba] Processed mock fallback for ${data.type}`);
      }
    } catch (err) {
      // Refund if failed
      await ledgerEngine.recordMerchantCredit(
        user.id,
        data.amount,
        `Refund: Failed ${data.type} to ${data.destination}`,
        `ref_${uuidv4()}`
      );
      return res.status(500).json({ error: `Nomba ${data.type} Failed: ${err.message}` });
    }

    const serviceTx = await prisma.serviceTransaction.create({
      data: {
        userId: user.id,
        type: data.type,
        amount: data.amount,
        destination: data.destination,
        status: "SUCCESS", 
        approvalStatus: "APPROVED",
        reference
      }
    });
    
    res.json(serviceTx);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/services/:id/approve", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    const { id } = req.params;
    
    const serviceTx = await prisma.serviceTransaction.findUnique({ where: { id, userId: user.id } });
    if (!serviceTx || serviceTx.approvalStatus !== "PENDING_APPROVAL") {
      return res.status(404).json({ error: "Pending transaction not found" });
    }

    try {
      const accountRef = "MERCHANT_WALLET"; 
      
      switch (serviceTx.type) {
        case "BANK_TRANSFER":
          await nombaService.transferBank({ amount: serviceTx.amount, accountRef, destinationAccount: serviceTx.destination, bankCode: "058" });
          break;
        case "WALLET_TRANSFER":
          await nombaService.transferWallet({ amount: serviceTx.amount, accountRef, destinationAccount: serviceTx.destination });
          break;
        case "AIRTIME":
          await nombaService.vendAirtime({ amount: serviceTx.amount, accountRef, phoneNumber: serviceTx.destination, network: "MTN" });
          break;
        case "DATA":
          await nombaService.vendData({ amount: serviceTx.amount, accountRef, phoneNumber: serviceTx.destination, network: "MTN", planCode: "1GB_DAILY" });
          break;
        case "ELECTRICITY":
          await nombaService.payElectricity({ amount: serviceTx.amount, accountRef, meterNumber: serviceTx.destination, provider: "IKEDC" });
          break;
        case "CABLE":
          await nombaService.payCableTv({ amount: serviceTx.amount, accountRef, smartCardNumber: serviceTx.destination, provider: "DSTV", packageCode: "COMPACT" });
          break;
        case "BETTING":
          await nombaService.payBetting({ amount: serviceTx.amount, accountRef, customerId: serviceTx.destination, provider: "BET9JA" });
          break;
        default:
          console.log(`[Nomba] Processed mock fallback for ${serviceTx.type}`);
      }
    } catch (err) {
      // Refund if failed
      await ledgerEngine.recordMerchantCredit(
        user.id,
        serviceTx.amount,
        `Refund: Failed ${serviceTx.type} to ${serviceTx.destination}`,
        `ref_${uuidv4()}`
      );
      await prisma.serviceTransaction.update({
         where: { id },
         data: { status: "FAILED", approvalStatus: "APPROVED" }
      });
      return res.status(500).json({ error: `Nomba ${serviceTx.type} Failed: ${err.message}` });
    }

    const updated = await prisma.serviceTransaction.update({
      where: { id },
      data: { status: "SUCCESS", approvalStatus: "APPROVED" }
    });
    
    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/banks", requireAuth, async (req, res) => {
  try {
    const banks = await nombaService.getBanks();
    res.json(banks);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/docs", async (req, res) => {
  res.sendFile(path.join(process.cwd(), "public/openapi.json"));
});

app.post("/api/banks/lookup", requireAuth, async (req, res) => {
  try {
    const { accountNumber, bankCode } = req.body;
    const lookup = await nombaService.lookupAccount(accountNumber, bankCode);
    res.json(lookup);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/reports/statements", requireAuth, async (req, res) => {
  const { accountId, startDate, endDate } = req.query;
  
  const where = { virtualAccountId: accountId };
  if (startDate && endDate) {
    where.createdAt = {
      gte: new Date(startDate),
      lte: new Date(endDate)
    };
  }

  const entries = await prisma.ledgerEntry.findMany({
    where,
    orderBy: { createdAt: "asc" }
  });

  res.json({ statement: entries });
});

app.get("/api/docs", (req, res) => {
  res.json({
    openapi: "3.0.0",
    info: { title: "Nexora REST API", version: "1.0.0" },
    paths: {
      "/api/accounts": { get: { description: "List accounts" }, post: { description: "Provision account" } },
      "/api/webhook/nomba": { post: { description: "Nomba webhook receiver" } },
      "/api/customers": { get: { description: "List customers" }, post: { description: "Create customer" } },
      "/api/invoices": { get: { description: "List invoices" }, post: { description: "Create invoice" } },
      "/api/transactions": { get: { description: "List transactions" } },
      "/api/exceptions": { get: { description: "List exceptions" } },
      "/api/services": { post: { description: "Perform outgoing service (Transfer, Airtime, etc)" } }
    }
  });
});

app.post("/api/seed", requireAuth, async (req, res) => {
  try {
    const user = (req).user;
    
    // Create demo customers
    const c1 = await prisma.customer.create({
      data: { userId: user.id, firstName: "Dangote", lastName: "Cement", email: "finance@dangote.com", phone: "08012345678", bvn: "22334455667" }
    });
    const c2 = await prisma.customer.create({
      data: { userId: user.id, firstName: "Nestle", lastName: "Nigeria", email: "payments@nestle.ng", phone: "08123456789", bvn: "33445566778" }
    });

    // Create demo virtual accounts
    const a1 = await prisma.virtualAccount.create({
      data: { userId: user.id, customerId: c1.id, accountNumber: "9910111213", accountName: "Dangote Cement Collections", bankName: "Nomba Bank", reference: "acc_demo_dangote", status: "ACTIVE" }
    });
    const a2 = await prisma.virtualAccount.create({
      data: { userId: user.id, customerId: c2.id, accountNumber: "9920212223", accountName: "Nestle NG Collections", bankName: "Nomba Bank", reference: "acc_demo_nestle", status: "ACTIVE" }
    });

    // Create demo invoices
    await prisma.invoice.create({
      data: { customerId: c1.id, amount: 2500000, reference: "inv_demo_001", status: "PENDING", dueDate: new Date(Date.now() + 86400000) }
    });
    await prisma.invoice.create({
      data: { customerId: c2.id, amount: 800000, reference: "inv_demo_002", status: "PENDING", dueDate: new Date(Date.now() + 86400000 * 3) }
    });
    await prisma.invoice.create({
      data: { customerId: c1.id, amount: 150000, reference: "inv_demo_003", status: "PAID", dueDate: new Date(Date.now() - 86400000) }
    });

    // Add some initial ledger entries for merchant
    await prisma.user.update({
      where: { id: user.id },
      data: { merchantBalance: 5000000 }
    });

    res.json({ message: "Demo data seeded successfully" });
  } catch (error) {
    res.status(500).json({ error: "Failed to seed demo data" });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
