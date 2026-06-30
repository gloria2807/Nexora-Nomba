import crypto from "crypto";

const BASE_URL = process.env.NOMBA_BASE_URL ?? "https://sandbox.nomba.com/v1";

export class NombaService {
  constructor() {
    this.accountId = process.env.NOMBA_ACCOUNT_ID || "";
    this.clientId = process.env.NOMBA_CLIENT_ID || "";
    this.clientSecret = process.env.NOMBA_CLIENT_SECRET || "";
    this.token = null;
    this.tokenExpiry = 0;
  }

  async authenticate() {
    if (this.token && Date.now() < this.tokenExpiry) {
      return this.token;
    }

    if (!this.clientId || !this.clientSecret || !this.accountId) {
      throw new Error(
        "Nomba credentials (NOMBA_CLIENT_ID, NOMBA_CLIENT_SECRET, NOMBA_ACCOUNT_ID) are missing"
      );
    }

    try {
      const response = await fetch(`${BASE_URL}/auth/token/issue`, {
        method: "POST",
        headers: {
          accountId: this.accountId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: this.clientId,
          client_secret: this.clientSecret,
        }),
      });

      if (!response.ok) {
        throw new Error(`Nomba Auth Failed: ${response.statusText}`);
      }

      const data = await response.json();

      this.token = data.data.access_token;
      this.tokenExpiry =
        Date.now() + data.data.expires_in * 1000 - 60000;

      return this.token;
    } catch (error) {
      console.error("[Nomba API Error] Authentication failed:", error);
      throw error;
    }
  }

  async request(endpoint, options = {}, retries = 3) {
    const token = await this.authenticate();
    const url = `${BASE_URL}${endpoint}`;

    const headers = {
      Authorization: `Bearer ${token}`,
      accountId: this.accountId,
      "Content-Type": "application/json",
      ...options.headers,
    };

    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      if (!response.ok) {
        if (response.status >= 500 && retries > 0) {
          console.warn(
            `[Nomba API] Error ${response.status}. Retrying... (${retries} left)`
          );

          await new Promise((res) => setTimeout(res, 1000));

          return this.request(endpoint, options, retries - 1);
        }

        const errData = await response.json().catch(() => ({}));

        throw new Error(
          errData.description ||
            errData.message ||
            `Nomba API Error: ${response.statusText}`
        );
      }

      return await response.json();
    } catch (error) {
      if (retries > 0 && error.message.includes("fetch")) {
        console.warn(
          `[Nomba API] Network Error. Retrying... (${retries} left)`
        );

        await new Promise((res) => setTimeout(res, 1000));

        return this.request(endpoint, options, retries - 1);
      }

      throw error;
    }
  }

  /**
   * Fetch Parent Account Details
   */
  async getParentAccount() {
    return this.request("/accounts");
  }

  /**
   * Provision a Dedicated Virtual Account
   */
  async createVirtualAccount(data) {
    return this.request("/virtual-accounts", {
      method: "POST",
      headers: {
        "x-idempotency-key": data.accountRef,
      },
      body: JSON.stringify({
        accountRef: data.accountRef,
        phoneNumber: data.phoneNumber || "08000000000",
        email: data.email || "test@example.com",
        accountName: data.accountName,
        currency: data.currency || "NGN",
        bvn: data.bvn,
      }),
    });
  }

  /**
   * Fetch Transactions
   */
  async fetchTransactions(accountNumber, limit = 50) {
    let endpoint = `/transactions/account?limit=${limit}`;

    if (accountNumber) {
      // Optional filtering if endpoint supports it.
    }

    return this.request(endpoint);
  }

  /**
   * Requery Transaction
   */
  async requeryTransaction(transactionReference) {
    return this.request(
      `/transactions/requery/${transactionReference}`
    );
  }

  /**
   * Bank Transfer
   */
  async transferBank(data) {
    return this.request("/transfers/bank", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        accountNumber: data.destinationAccount,
        bankCode: data.bankCode,
        narration: data.narration,
      }),
    });
  }

  /**
   * Wallet Transfer
   */
  async transferWallet(data) {
    return this.request("/transfers/wallet", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        accountNumber: data.destinationAccount,
        narration: data.narration,
      }),
    });
  }

  /**
   * Airtime
   */
  async vendAirtime(data) {
    return this.request("/vending/airtime", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        phoneNumber: data.phoneNumber,
        network: data.network,
      }),
    });
  }

  /**
   * Data
   */
  async vendData(data) {
    return this.request("/vending/data", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        phoneNumber: data.phoneNumber,
        network: data.network,
        planCode: data.planCode,
      }),
    });
  }

  /**
   * Electricity
   */
  async payElectricity(data) {
    return this.request("/bills/electricity", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        meterNumber: data.meterNumber,
        provider: data.provider,
      }),
    });
  }

  /**
   * Cable TV
   */
  async payCableTv(data) {
    return this.request("/bills/cabletv", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        smartCardNumber: data.smartCardNumber,
        provider: data.provider,
        packageCode: data.packageCode,
      }),
    });
  }

  /**
   * Betting
   */
  async payBetting(data) {
    return this.request("/bills/betting", {
      method: "POST",
      body: JSON.stringify({
        amount: data.amount,
        accountRef: data.accountRef,
        customerId: data.customerId,
        provider: data.provider,
      }),
    });
  }

  /**
   * Account Lookup
   */
  async lookupAccount(accountNumber, bankCode) {
    return this.request("/transfers/bank/lookup", {
      method: "POST",
      body: JSON.stringify({
        accountNumber,
        bankCode,
      }),
    });
  }

  /**
   * Bank List
   */
  async getBanks() {
    return this.request("/transfers/banks");
  }

  /**
   * Verify Webhook Signature
   */
  verifySignature(rawBody, signature) {
    const secret = this.clientSecret;

    if (!secret || !signature) return false;

    const hash = crypto
      .createHmac("sha512", secret)
      .update(rawBody)
      .digest("hex");

    return signature === hash;
  }
}

export const nombaService = new NombaService();