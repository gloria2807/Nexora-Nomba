import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export class ReconciliationService {
  /**
   * Reconciles an incoming transaction against pending invoices and updates customer credit wallet if needed.
   * Features:
   * - Invoice matching (amount matching, reference matching)
   * - Customer name similarity matching
   * - Partial payment allocation
   * - Overpayment allocation
   * - Duplicate detection
   * - Unmatched payment detection -> Customer credit wallet
   * - KYC tier changes
   * - Risk scoring
   * - Audit logs
   * - Reconciliation confidence scoring
   */
  async reconcileTransaction(transactionId) {
    const transaction = await prisma.transaction.findUnique({
      where: { id: transactionId },
      include: { virtualAccount: { include: { customer: true } } }
    });

    if (!transaction) throw new Error("Transaction not found");

    if (transaction.reconciliationId) {
      await this.logAudit("RECONCILIATION_SKIP", transaction.id, "Transaction", "Already reconciled");
      return; // Duplicate transaction / already reconciled
    }

    const { virtualAccount, amount, reference, senderName, narration } = transaction;

    if (!virtualAccount.customerId) {
      // Unmatched - no customer linked
      await this.createException("UNMATCHED", reference, "Virtual account has no linked customer");
      await this.logAudit("RECONCILIATION_FAILED", transaction.id, "Transaction", "Unmatched customer");
      return;
    }

    const customer = virtualAccount.customer;
    let confidenceScore = 100;

    // Check for customer name change / discrepancy
    if (senderName && !this.isNameSimilar(senderName, `${customer.firstName} ${customer.lastName}`)) {
      confidenceScore -= 30; // Deduct score for name mismatch
      await this.logAudit("NAME_MISMATCH", transaction.id, "Transaction", `Sender name ${senderName} does not perfectly match customer name`);
      // Update risk score
      await this.updateRiskScore(customer.id, 0.5);
    }

    // Find pending or partial invoices for this customer, ordered by due date
    const invoices = await prisma.invoice.findMany({
      where: {
        customerId: customer.id,
        status: { in: ["PENDING", "PARTIAL"] }
      },
      orderBy: { dueDate: "asc" }
    });

    let remainingAmount = amount;
    const reconciliations = [];

    // Strategy 1: Reference Matching (Highest Confidence)
    let matchedInvoice = invoices.find(inv => narration && narration.includes(inv.reference));
    
    if (matchedInvoice) {
      const dueAmount = matchedInvoice.amount - matchedInvoice.amountPaid;
      if (remainingAmount >= dueAmount) {
        // Full payment or overpayment of the referenced invoice
        await this.applyPaymentToInvoice(matchedInvoice, dueAmount, transaction.id, confidenceScore);
        remainingAmount -= dueAmount;
      } else {
        // Partial payment of referenced invoice
        await this.applyPaymentToInvoice(matchedInvoice, remainingAmount, transaction.id, confidenceScore);
        remainingAmount = 0;
      }
    } 

    // Strategy 2: Exact Amount Match on remaining amount (High Confidence)
    if (remainingAmount > 0) {
      let amountMatchInvoice = invoices.find(inv => (inv.amount - inv.amountPaid) === remainingAmount);
      if (amountMatchInvoice) {
        // Penalize score slightly if we had to fall back to amount match instead of reference match
        if (invoices.length > 1) confidenceScore = Math.min(confidenceScore, 90);
        await this.applyPaymentToInvoice(amountMatchInvoice, remainingAmount, transaction.id, confidenceScore);
        remainingAmount = 0;
      }
    }

    // Strategy 3: Waterfall allocation to oldest invoices (Medium Confidence)
    if (remainingAmount > 0) {
      if (invoices.length > 0) confidenceScore = Math.min(confidenceScore, 70);
      
      for (const invoice of invoices) {
        if (remainingAmount <= 0) break;
        // Skip if already fully paid in this run
        const currentInvoiceState = await prisma.invoice.findUnique({ where: { id: invoice.id } });
        if (!currentInvoiceState || currentInvoiceState.status === "PAID") continue;

        const dueAmount = currentInvoiceState.amount - currentInvoiceState.amountPaid;
        const amountToApply = Math.min(dueAmount, remainingAmount);
        
        await this.applyPaymentToInvoice(currentInvoiceState, amountToApply, transaction.id, confidenceScore);
        remainingAmount -= amountToApply;
      }
    }

    if (remainingAmount > 0) {
      // Overpayment allocation / Unmatched -> Customer credit wallet
      await prisma.customer.update({
        where: { id: customer.id },
        data: { creditBalance: { increment: remainingAmount } }
      });
      await this.createException("OVERPAYMENT", reference, `Overpayment of ${remainingAmount} added to wallet`);
      await this.logAudit("WALLET_CREDIT", customer.id, "Customer", `Credited ${remainingAmount} to wallet due to overpayment/unmatched funds`);
      
      // Auto-upgrade KYC tier if they carry a high balance (dummy logic for KYC tier changes)
      const updatedCustomer = await prisma.customer.findUnique({ where: { id: customer.id } });
      if (updatedCustomer && updatedCustomer.creditBalance > 1000000 && updatedCustomer.kycTier < 2) {
         await prisma.customer.update({ where: { id: customer.id }, data: { kycTier: 2 } });
         await this.logAudit("KYC_UPGRADE", customer.id, "Customer", "Upgraded KYC Tier due to high balance");
      }
    }

    await this.logAudit("RECONCILIATION_COMPLETE", transaction.id, "Transaction", `Reconciliation algorithm completed with confidence ${confidenceScore}%`);
  }

  async applyPaymentToInvoice(invoice, amount, transactionId, confidenceScore) {
    const newPaid = invoice.amountPaid + amount;
    let newStatus = invoice.status;
    
    if (newPaid >= invoice.amount) {
      newStatus = "PAID";
    } else if (newPaid > 0) {
      newStatus = "PARTIAL";
    }

    await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        amountPaid: newPaid,
        status: newStatus
      }
    });

    const recon = await prisma.reconciliation.create({
      data: {
        invoiceId: invoice.id,
        amountApplied: amount,
        status: "MATCHED",
        confidenceScore
      }
    });

    await prisma.transaction.update({
      where: { id: transactionId },
      data: { reconciliationId: recon.id }
    });

    await this.logAudit("INVOICE_PAYMENT_APPLIED", invoice.id, "Invoice", `Applied ${amount} to invoice (Score: ${confidenceScore})`);
  }

  async createException(type, reference, details) {
    await prisma.exception.create({
      data: { type, reference, details }
    });
  }

  async updateRiskScore(customerId, score) {
    await prisma.customer.update({
      where: { id: customerId },
      data: { riskScore: { increment: score } }
    });
  }

  async logAudit(action, entityId, entityType, details, userId) {
    await prisma.auditLog.create({
      data: { action, entityId, entityType, details, userId }
    });
  }

  /**
   * Generates Daily Reconciliation Report
   */
  async generateDailyReport() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const transactions = await prisma.transaction.findMany({
      where: { createdAt: { gte: startOfDay } }
    });

    const totalProcessed = transactions.length;
    const totalAmount = transactions.reduce((sum, tx) => sum + tx.amount, 0);
    const reconciled = transactions.filter(tx => tx.reconciliationId !== null);
    const reconciledAmount = reconciled.reduce((sum, tx) => sum + tx.amount, 0);

    return {
      totalProcessed,
      totalAmount,
      reconciledCount: reconciled.length,
      reconciledAmount,
      unreconciledCount: totalProcessed - reconciled.length,
      unreconciledAmount: totalAmount - reconciledAmount,
      collectionEfficiency: totalProcessed > 0 ? (reconciled.length / totalProcessed) * 100 : 0
    };
  }

  isNameSimilar(name1, name2) {
    const normalize = (str) => str.toLowerCase().replace(/[^a-z0-9]/g, '');
    const n1 = normalize(name1);
    const n2 = normalize(name2);
    // Simple subset check or exact match
    return n1.includes(n2) || n2.includes(n1);
  }
}

export const reconciliationService = new ReconciliationService();
