# Upgrade Family Wallet Savings v1.1.0

## Important: existing database is preserved
This is an additive upgrade. It adds only the `Savings` sheet and new API actions. It does not delete or recreate any existing sheet, does not alter existing PIN hashes, does not clear transactions, and does not reset wallet opening balances.

## Deployment order
1. Make a copy of the existing Google Spreadsheet as a backup.
2. Replace Apps Script `Code.gs` with `gas/Code.gs` from this package.
3. Run `initializeFamilyWallet()` once. It calls `ensureSheet_` for the new `Savings` sheet and reuses/creates only missing sheets. Existing sheets and rows are retained. Do not run any reset/clear function.
4. Check that the spreadsheet now has a `Savings` tab with the header row.
5. Deploy Apps Script as a **New version**, retaining the same Web App URL and Script Properties (`SPREADSHEET_ID`, `RECEIPTS_FOLDER_ID`, `PROXY_SECRET`). Existing setup PIN properties are not required once Users already exists; the initializer now checks this before validating setup PINs.
6. Push the full updated project to the existing GitHub repository, then redeploy the existing Vercel project. Keep the same Vercel environment variables.
7. Reload the PWA. The service worker cache was bumped to `v1.1.0` to refresh the UI files.

## How Savings works
- `GOAL` rows store the goal settings; `MOVEMENT` rows store allocations or releases. Both live in the single `Savings` sheet.
- `virtual` means a logical earmark of funds in one or more existing wallets.
- `physical` means a dedicated wallet is selected for the goal; movements remain tied to that wallet.
- `personal` goals belong to the logged-in user. `family` goals are shared and visible to both family members.
- Savings allocation does not create bank transfers and does not change wallet balances. It is a sub-allocation of wallet assets, so the total asset figure is not increased by savings.
- An allocation requires a source wallet and cannot exceed its unallocated balance. A release cannot exceed the goal allocation on that wallet.
- When money actually leaves the bank/cash/e-wallet, also record the real Expense or Transfer transaction. A release from a savings goal only frees the earmark; it is not itself a bank transaction.
- Existing income, expense and transfer offline queue is unchanged. Creating goals and changing savings allocations currently requires internet access.
