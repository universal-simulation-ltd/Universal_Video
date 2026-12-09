// Practice mode (SDK 0.274.0+): must run before anything reads storage.
import '@unisim/sdk/practice-boot'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { UniversalProvider, installBoxStyles, installButtonStyles, installTabStyles } from '@unisim/sdk'
import App from './App'
import './index.css'

// Universal Video never sends a byte of anyone's footage anywhere. We still
// mount <UniversalProvider> so the shared navbar works.
//
// No accounts of its own (James, 2026-10-20: no logins in first iterations
// unless they improve the experience; Docs_UNI_SIM/login-free-plan.md).
// Signing in never unlocked anything here, so `noAccounts: true` drops the
// account rows; with it the SDK's anonymous open count is off too (SDK 0.187),
// as in Charts, Beam and the rest. Since SDK 0.211.0 it no longer keeps the
// app signed out: a suite session the browser already holds is read and
// followed (Global Tuning comes with it) and Tune this app offers a discreet
// Sign in.
//
// The fallback is the REAL public suite project (publishable anon key — safe to
// ship; RLS is the security boundary). Env overrides.
//
// ⚠️ 'video' AND THE product_code ENUM — read before shipping.
//
// `useUsageTracker()` inserts into usage_events with `product: config.product`,
// and product_code is a Postgres ENUM. A value that isn't in the enum makes
// every insert FAIL — silently, and only for SIGNED-IN visitors, so the app
// looks perfect in the state most people use it in. That is not hypothetical:
// Universal Converter and Universal USB both shipped that way and lost every
// usage event from launch until migration 0107 caught it.
//
// STATUS 2026-08-06 — both halves are DONE, which is why there is no cast on
// the `product` line below:
//
//   1. `alter type product_code add value if not exists 'video';` landed in
//      backoffice/universal-platform as migration 0112 and is applied to prod.
//      (It had to be its own migration — Postgres will not let a newly added
//      enum value be USED in the transaction that adds it.)
//   2. 'video' is in `ProductCode` (packages/sdk/src/types.ts), in
//      `SuiteProductId` (packages/sdk/src/SuiteSwitcher.tsx) and in
//      `UNIVERSAL_APP_PRODUCTS` (packages/sdk/src/provider.tsx). Shipped in
//      @unisim/sdk 0.85.0.
//
// So `product: 'video'` type-checks *because the union really contains it* —
// not because a cast talked the compiler out of an objection. Never write
// `as unknown as ProductCode` in this repo: that cast is exactly what let the
// Converter/USB bug survive to production. If the type ever fights you here,
// the type is telling you the enum is missing a value — go add it.
//
// One thing 'video' is still missing: an entry in the SDK's
// DEFAULT_UNIVERSAL_APPS_PRODUCTS catalogue, which is where the navbar reads
// the product's display name from. Until the SDK ships one, App.tsx passes a
// local catalogue (see lib/catalogue.tsx).

const universalConfig = {
  supabaseUrl: import.meta.env.VITE_PLATFORM_SUPABASE_URL || 'https://rygfxgalojojppxmhddo.supabase.co',
  supabaseAnonKey: import.meta.env.VITE_PLATFORM_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ5Z2Z4Z2Fsb2pvanBweG1oZGRvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg3NTY4MjUsImV4cCI6MjA5NDMzMjgyNX0.hLy_vt9vY_rdPKF3nL32yAuMCD604E3CH5VM7D7CaNE',
  product: 'video' as const,
  cookieDomain: import.meta.env.PROD ? '.unisim.co.uk' : undefined,
  noAccounts: true,
}

// The suite's key buttons and tray tabs (SDK 0.216, BRANDING.md → Buttons,
// Tabs), used as `u-btn` / `u-tabs` class strings.
installButtonStyles()
installTabStyles()
// The suite's box marks (BRANDING.md → Boxes), also as class strings
// (u-box u-box--orbit / --key / --frame): the sheet goes in once.
installBoxStyles()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <UniversalProvider config={universalConfig}>
      <App />
    </UniversalProvider>
  </React.StrictMode>
)
