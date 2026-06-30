# Nexora - Dedicated Virtual Accounts Platform

Nexora is a robust, production-ready Dedicated Virtual Accounts and Treasury Management platform built on top of the Nomba Sandbox API. 

This platform allows corporate clients to provision dedicated accounts for their customers, automatically reconcile inbound transfers against pending invoices, execute high-volume outward transfers, and vend value-added services (VAS).

## 🚀 Key Features

*   **Account Provisioning Flow**: Millisecond-provisioning of dedicated static NUBAN-like virtual accounts via the Nomba API.
*   **Inbound Transfer Reconciliation**: A powerful local ledger and reconciliation engine that matches incoming webhooks against pending invoices using reference matching, amount matching, and waterfall allocation.
*   **Customer-level Statements & Reporting**: Deep historical tracking of customer credit balances, invoices, transactions, and automated KYC tier management.
*   **Misdirected Payments & Edge Cases**: Built-in exception handling for closed accounts, overpayments, name mismatches (similarity scoring), and risk profiling.
*   **Clean Developer API**: A comprehensive public REST API allowing external systems to manage accounts, process transfers, and subscribe to webhooks.
*   **Idempotency & Rate Limiting**: Developer APIs include basic idempotency keys and rate-limiting structures out-of-the-box.
*   **Extensive Nomba API Coverage**: Integrating Bank/Wallet transfers, Airtime, Data, Cable, Electricity, Betting, Account Lookup, and Bank Codes using Sandbox mocks.

## 🛠 Tech Stack

*   **Frontend**: React 19, Vite, Tailwind CSS v4, Framer Motion, Recharts, Lucide Icons, React Query.
*   **Backend**: Node.js, Express, TypeScript.
*   **Database**: SQLite via Prisma ORM (production ready for scaling to Postgres/CloudSQL).
*   **Integrations**: Nomba API Sandbox.

## 📐 Architecture Diagram

```mermaid
graph TD
    Client[Web Dashboard / End User] -->|React SPA| API[Express API Server]
    ExtDev[Downstream Integrations] -->|Public REST API| API
    API --> Ledger[Ledger Engine]
    API --> Recon[Reconciliation Engine]
    API --> NombaService[Nomba Service Client]
    NombaService <--> NombaAPI[Nomba Sandbox API]
    NombaAPI -->|Webhooks| API
    Ledger --> DB[(Prisma / SQLite)]
    Recon --> DB
```

## 📦 Local Setup

1. **Clone & Install**:
   \`\`\`bash
   npm install
   \`\`\`

2. **Environment Variables**:
   Copy \`.env.example\` to \`.env\` and configure your Nomba Sandbox credentials.
   \`\`\`env
   NOMBA_BASE_URL="https://api.sandbox.nomba.com/v1"
   NOMBA_CLIENT_ID="your_sandbox_client_id"
   NOMBA_CLIENT_SECRET="your_sandbox_client_secret"
   NOMBA_ACCOUNT_ID="your_sandbox_account_id"
   WEBHOOK_SECRET="your_sandbox_webhook_secret"
   \`\`\`

3. **Database Setup**:
   \`\`\`bash
   npx prisma generate
   npx prisma db push
   \`\`\`

4. **Run Development Server**:
   \`\`\`bash
   npm run dev
   \`\`\`
   The app will run on \`http://localhost:5173\`.

## ☁️ Deployment (Render / Vercel)

This application uses a unified Full-Stack architecture built using Express and Vite middleware.

### Render Deployment
1. Connect your GitHub repository to a new Render **Web Service**.
2. **Build Command**: \`npm install && npx prisma generate && npx prisma db push && npm run build\`
3. **Start Command**: \`npm start\` (runs \`node dist/server.cjs\`).
4. Ensure you set all the Environment Variables in the Render dashboard, including \`NODE_ENV=production\`.

### Vercel Deployment
While Vercel is great for SPAs, this app relies heavily on a long-running Express server and background reconciliation queues. For Vercel, you would typically split the frontend and host the backend on a service like Render or Heroku. However, if deployed entirely, you must configure \`vercel.json\` to route API requests to serverless functions, which may require refactoring the Express entrypoint into Vercel Serverless Functions. Render is strongly recommended.

## 🔧 Clean Developer API

Nexora exposes a robust public API (`/api/public/v1`) designed for downstream integrators.

*   **Virtual Accounts**: `GET /api/public/v1/virtual-accounts`, `POST /api/public/v1/virtual-accounts`
*   **Transfers**: `POST /api/public/v1/transfers`
*   **Webhooks**: `POST /api/public/v1/webhooks`

Available artifacts in the **Developers** tab of the dashboard:
*   **OpenAPI Specification** (`openapi.json`)
*   **Postman Collection** (`postman_collection.json`)
*   **TypeScript SDK Example** (In-dashboard viewing)

All public endpoints support:
*   `Authorization: Bearer <API_KEY>`
*   `x-idempotency-key: <UUID>`

Enjoy building the future of African digital treasury!
