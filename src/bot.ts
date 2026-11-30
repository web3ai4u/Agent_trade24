import 'dotenv/config';
import { Connection, Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { Bot } from 'grammy';
import { readFile, writeFile } from 'node:fs/promises';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}; set it in .env`);
  return value;
};

const bot = new Bot(required('TELEGRAM_BOT_TOKEN'));
const ownerId = Number(required('TELEGRAM_OWNER_ID'));
const connection = new Connection(process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com');
const apiKey = required('JUPITER_API_KEY');
const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(required('SOLANA_PRIVATE_KEY'))));
const takeProfit = Number(process.env.TAKE_PROFIT_PERCENT ?? '25');
const stopLoss = Number(process.env.STOP_LOSS_PERCENT ?? '15');
const positionsPath = new URL('../positions.json', import.meta.url);
const SOL_MINT = 'So11111111111111111111111111111111111111112';

interface Position {
  mint: string;
  tokenAmount: string;
  entrySolLamports: string;
  entryPriceLamports: string;
}

let positions: Position[] = [];

async function loadPositions() {
  try {
    positions = JSON.parse(await readFile(positionsPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await savePositions();
  }
}

async function savePositions() {
  await writeFile(positionsPath, JSON.stringify(positions, null, 2));
}

async function jupiterGet(path: string) {
  const response = await fetch(`https://api.jup.ag/swap/v2/${path}`, {
    headers: { 'x-api-key': apiKey },
  });
  if (!response.ok) throw new Error(`Jupiter ${response.status}: ${await response.text()}`);
  return response.json();
}

async function swap(inputMint: string, outputMint: string, amount: string): Promise<{ outputAmount: string }> {
  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount,
    taker: keypair.publicKey.toBase58(),
  });
  const order = await jupiterGet(`order?${params}`) as {
    inAmount: string;
    outAmount: string;
    transaction: string | null;
  };
  if (!order.transaction) throw new Error('Jupiter did not return a transaction');

  const transaction = VersionedTransaction.deserialize(Buffer.from(order.transaction, 'base64'));
  transaction.sign([keypair]);
  const signature = await connection.sendTransaction(transaction, { maxRetries: 2 });
  const result = await connection.confirmTransaction(signature, 'confirmed');
  if (result.value.err) throw new Error(`Transaction failed: ${JSON.stringify(result.value.err)}\n${signature}`);
  return { outputAmount: order.outAmount };
}

async function quote(inputMint: string, outputMint: string, amount: string) {
  const params = new URLSearchParams({ inputMint, outputMint, amount, taker: keypair.publicKey.toBase58() });
  const order = await jupiterGet(`order?${params}`) as { outAmount: string };
  return BigInt(order.outAmount);
}

bot.use(async (ctx, next) => {
  if (ctx.from?.id !== ownerId) {
    await ctx.reply('This bot is private.');
    return;
  }
  await next();
});

bot.command('start', (ctx) => ctx.reply(
  'Solana memecoin bot ready.\n' +
  '/buy <mint_address> <amount_sol>\n' +
  '/sell <mint_address> <percent>\n' +
  '/balance\n/positions',
));

bot.command('buy', async (ctx) => {
  const [mintText, solText, ...extra] = ctx.match.trim().split(/\s+/);
  const sol = Number(solText);
  if (!mintText || !solText || extra.length || !Number.isFinite(sol) || sol <= 0) {
    return ctx.reply('Usage: /buy <mint_address> <amount_sol>');
  }

  let mint: PublicKey;
  try { mint = new PublicKey(mintText); } catch { return ctx.reply('Invalid mint address.'); }

  const lamports = BigInt(Math.round(sol * 1_000_000_000));
  try {
    const result = await swap(SOL_MINT, mint.toBase58(), lamports.toString());
    const tokenAmount = BigInt(result.outputAmount);
    const entryPrice = lamports * 1_000_000n / tokenAmount;
    positions.push({
      mint: mint.toBase58(),
      tokenAmount: tokenAmount.toString(),
      entrySolLamports: lamports.toString(),
      entryPriceLamports: entryPrice.toString(),
    });
    await savePositions();
    await ctx.reply(`Bought ${tokenAmount} raw units of ${mint.toBase58()} for ${sol} SOL.`);
  } catch (error) {
    await ctx.reply(`Buy failed: ${String(error)}`);
  }
});

bot.command('sell', async (ctx) => {
  const [mintText, percentText, ...extra] = ctx.match.trim().split(/\s+/);
  const percent = Number(percentText);
  if (!mintText || !percentText || extra.length || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
    return ctx.reply('Usage: /sell <mint_address> <percent>');
  }

  let mint: PublicKey;
  try { mint = new PublicKey(mintText); } catch { return ctx.reply('Invalid mint address.'); }

  const matching = positions.filter((p) => p.mint === mint.toBase58());
  const total = matching.reduce((sum, p) => sum + BigInt(p.tokenAmount), 0n);
  if (total === 0n) return ctx.reply('No open position for this mint.');

  const sellAmount = total * BigInt(Math.round(percent * 100)) / 10_000n;
  try {
    await swap(mint.toBase58(), SOL_MINT, sellAmount.toString());
    let remaining = sellAmount;
    for (const position of matching) {
      const amount = BigInt(position.tokenAmount);
      if (remaining === 0n) break;
      const sold = amount < remaining ? amount : remaining;
      position.tokenAmount = (amount - sold).toString();
      remaining -= sold;
    }
    positions = positions.filter((p) => BigInt(p.tokenAmount) > 0n);
    await savePositions();
    await ctx.reply(`Sold ${percent}% of ${mint.toBase58()}.`);
  } catch (error) {
    await ctx.reply(`Sell failed: ${String(error)}`);
  }
});

bot.command('balance', async (ctx) => {
  try {
    const lamports = await connection.getBalance(keypair.publicKey);
    await ctx.reply(`Balance: ${(lamports / 1_000_000_000).toFixed(4)} SOL\nAddress: ${keypair.publicKey.toBase58()}`);
  } catch (error) {
    await ctx.reply(`Balance check failed: ${String(error)}`);
  }
});

bot.command('positions', async (ctx) => {
  if (positions.length === 0) return ctx.reply('No open positions.');
  const lines: string[] = [];
  for (const position of positions) {
    try {
      const value = await quote(position.mint, SOL_MINT, position.tokenAmount);
      const entry = BigInt(position.entrySolLamports);
      const pnl = entry === 0n ? 0 : Number((value - entry) * 10_000n / entry) / 100;
      lines.push(`${position.mint}\nValue: ${Number(value) / 1e9} SOL | P/L: ${pnl.toFixed(2)}%`);
    } catch (error) {
      lines.push(`${position.mint}\nQuote unavailable: ${String(error)}`);
    }
  }
  await ctx.reply(lines.join('\n\n'));
});

let checking = false;
async function checkTpSl() {
  if (checking) return;
  checking = true;
  try {
    for (const position of [...positions]) {
      try {
        const value = await quote(position.mint, SOL_MINT, position.tokenAmount);
        const entry = BigInt(position.entrySolLamports);
        if (entry === 0n) continue;
        const changeBps = (value - entry) * 10_000n / entry;
        if (changeBps >= BigInt(Math.round(takeProfit * 100)) || changeBps <= -BigInt(Math.round(stopLoss * 100))) {
          await swap(position.mint, SOL_MINT, position.tokenAmount);
          positions = positions.filter((p) => p !== position);
          await savePositions();
          const reason = changeBps >= BigInt(Math.round(takeProfit * 100)) ? 'Take-Profit' : 'Stop-Loss';
          await bot.api.sendMessage(ownerId, `${reason} sold ${position.mint} (${(Number(changeBps) / 100).toFixed(2)}%).`);
        }
      } catch (error) {
        console.error(`TP/SL check failed for ${position.mint}:`, error);
      }
    }
  } finally {
    checking = false;
  }
}

await loadPositions();
console.log(`Bot started for ${keypair.publicKey.toBase58()}`);
setInterval(() => void checkTpSl(), 10_000);
bot.catch((error) => console.error('Bot error:', error));
await bot.start();
