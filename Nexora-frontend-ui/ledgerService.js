import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export class LedgerEngine {
  async recordVirtualAccountCredit(accountId, amount, reference, description) {
    return prisma.$transaction(async (tx) => {
      const account = await tx.virtualAccount.findUnique({
        where: { id: accountId },
      });

      if (!account) throw new Error("Account not found");

      const lastEntry = await tx.ledgerEntry.findFirst({
        where: { virtualAccountId: accountId },
        orderBy: { createdAt: "desc" },
      });

      const previousBalance = lastEntry?.balanceAfter || 0;
      const newBalance = previousBalance + amount;

      await tx.ledgerEntry.create({
        data: {
          virtualAccountId: accountId,
          amount,
          type: "CREDIT",
          balanceAfter: newBalance,
          description,
        },
      });

      // Also credit the merchant balance
      const user = await tx.user.update({
        where: { id: account.userId },
        data: {
          merchantBalance: {
            increment: amount,
          },
        },
      });

      const lastUserEntry = await tx.ledgerEntry.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      });

      const previousUserBalance = lastUserEntry?.balanceAfter || 0;

      await tx.ledgerEntry.create({
        data: {
          userId: user.id,
          amount,
          type: "CREDIT",
          balanceAfter: previousUserBalance + amount,
          description: `Virtual Account credit rollup: ${reference}`,
        },
      });

      return newBalance;
    });
  }

  async recordMerchantDebit(userId, amount, description, reference) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
      });

      if (!user) throw new Error("User not found");

      if (user.merchantBalance < amount) {
        throw new Error("Insufficient merchant balance");
      }

      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: {
          merchantBalance: {
            decrement: amount,
          },
        },
      });

      await tx.ledgerEntry.create({
        data: {
          userId,
          amount,
          type: "DEBIT",
          balanceAfter: updatedUser.merchantBalance,
          description: `${description} - Ref: ${reference}`,
        },
      });

      return updatedUser.merchantBalance;
    });
  }

  async recordMerchantCredit(userId, amount, description, reference) {
    return prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: {
          merchantBalance: {
            increment: amount,
          },
        },
      });

      await tx.ledgerEntry.create({
        data: {
          userId,
          amount,
          type: "CREDIT",
          balanceAfter: updatedUser.merchantBalance,
          description: `${description} - Ref: ${reference}`,
        },
      });

      return updatedUser.merchantBalance;
    });
  }
}

export const ledgerEngine = new LedgerEngine();