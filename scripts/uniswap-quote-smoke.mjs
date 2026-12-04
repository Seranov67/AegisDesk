// Read-only smoke. Key and swapper are loaded from process environment.
const { UNISWAP_API_KEY: key, SEPOLIA_SWAPPER: swapper } = process.env;
if (!key || !/^0x[0-9a-fA-F]{40}$/.test(swapper ?? '')) {
  console.error('Set UNISWAP_API_KEY and SEPOLIA_SWAPPER');
  process.exit(2);
}
const pairs = [
  ['ETH->WETH', '0x0000000000000000000000000000000000000000', '0xfff9976782d46cc05630d1f6ebab18b2324d6b14'],
];
let successes = 0;
let errors = 0;
for (const [label, tokenIn, tokenOut] of pairs) {
  try {
    const res = await fetch('https://trade-api.gateway.uniswap.org/v1/quote', {
      method: 'POST',
      headers: { 'x-api-key': key, 'Content-Type': 'application/json', 'x-universal-router-version': '2.1.2' },
      body: JSON.stringify({ type:'EXACT_INPUT', amount:'1000000000000000', tokenInChainId:11155111, tokenOutChainId:11155111, tokenIn, tokenOut, swapper, slippageTolerance:0.5 }),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    const response = await res.json().catch(() => null);
    const hasRoute = res.ok && typeof response?.routing === 'string' && response.routing.length > 0;
    if (hasRoute) successes++;
    else if (res.status !== 404) errors++;
    const routing = hasRoute && /^[A-Z0-9_]{1,32}$/.test(response.routing) ? response.routing : '-';
    console.log(`${label} HTTP ${res.status} route=${hasRoute ? 'yes' : 'no'} routing=${routing}`);
  } catch {
    errors++;
    console.log(`${label} request failed`);
  }
}
console.log(successes ? 'WRAP_QUOTE_AVAILABLE' : errors ? 'INDETERMINATE' : 'NO_ROUTE');
process.exitCode = successes ? 0 : errors ? 2 : 1;
