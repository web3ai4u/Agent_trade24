# Solana memecoin Telegram trading bot

MVP Telegram bot for personal trading on Solana memecoins through Jupiter Swap API v2.

## GitHub Codespaces setup

Requirements: Node.js 20, Telegram account, Solana wallet private key, Jupiter API key.

```bash
npm install
cp .env.example .env
```

Configure `.env`:

- `TELEGRAM_BOT_TOKEN`: token from `@BotFather`
- `TELEGRAM_OWNER_ID`: your numeric Telegram user ID
- `SOLANA_PRIVATE_KEY`: wallet secret key as JSON byte array, for example `[1,2,3,...]`
- `JUPITER_API_KEY`: key for Jupiter API v2
- `SOLANA_RPC_URL`: optional Solana RPC endpoint
- `TAKE_PROFIT_PERCENT`: default `25`
- `STOP_LOSS_PERCENT`: default `15`

Start in development mode:

```bash
npm run dev
```

Or compile and run:

```bash
npm run build
npm start
```

Keep the Codespace running while trading. Open a terminal port is not required because the bot starts long polling.

## Commands

- `/start`
- `/buy <mint_address> <amount_sol>`
- `/sell <mint_address> <percent>`
- `/balance`
- `/positions`

Open positions are saved in `positions.json`. Positions are checked every 10 seconds and sold automatically on the configured Take-Profit or Stop-Loss level.

## Jupiter flow

Every swap uses Jupiter Swap API v2:

1. Call `/swap/v2/order` to obtain a swap transaction.
2. Deserialize and sign the returned transaction with `SOLANA_PRIVATE_KEY`.
3. Send and confirm it through the configured Solana RPC.

Never commit `.env` or `positions.json`. The private key must remain only in `.env`.
