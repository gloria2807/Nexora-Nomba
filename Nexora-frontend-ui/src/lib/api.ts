export async function fetcher(url: string, options?: RequestInit): Promise<any> {
  const res = await fetch(url, options);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || 'An error occurred');
  }
  return res.json();
}

export const api = {
  me: () => fetcher('/api/me'),
  getCustomers: () => fetcher('/api/customers'),
  createCustomer: (data: any) =>
    fetcher('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  getAccounts: () => fetcher('/api/accounts'),
  createAccount: (data: any) =>
    fetcher('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  getTransactions: () => fetcher('/api/transactions'),
  simulateTransfer: (data: any) =>
    fetcher('/api/simulate-transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  getInvoices: () => fetcher('/api/invoices'),
  createInvoice: (data: any) =>
    fetcher('/api/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  getExceptions: () => fetcher('/api/exceptions'),
  resolveException: (id: string) =>
    fetcher(`/api/exceptions/${id}/resolve`, { method: 'PUT' }),
  getReconciliationReport: () => fetcher('/api/reconciliation/report'),
  getAuditLogs: () => fetcher('/api/audit-logs'),
  getMerchantBalance: () => fetcher('/api/merchant'),
  getSettlements: () => fetcher('/api/merchant/settlements'),
  getServices: () => fetcher('/api/services'),
  getPendingApprovals: () => fetcher('/api/services/pending-approvals'),
  approveService: (id: string) => fetcher(`/api/services/${id}/approve`, { method: 'POST' }),
  rejectService: (id: string) => fetcher(`/api/services/${id}/reject`, { method: 'POST' }),
  payService: (data: any) =>
    fetcher('/api/services', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  getStatements: (accountId: string, startDate?: string, endDate?: string) => {
    const params = new URLSearchParams({ accountId });
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);
    return fetcher(`/api/reports/statements?${params.toString()}`);
  },
  getDocs: () => fetcher('/api/docs'),
  seedData: () => fetcher('/api/seed', { method: 'POST' }),
};
