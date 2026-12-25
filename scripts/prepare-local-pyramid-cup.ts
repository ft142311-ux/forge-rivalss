import { generatePyramidCup } from '../src/app/actions/cup-engine';

async function main() {
  const result = await generatePyramidCup(1, { allowInitialBootstrap: true });
  console.log('[LOCAL CUP] Pyramid Cup prepared:', JSON.stringify(result));
}

main().catch((error) => {
  console.error('[LOCAL CUP] Pyramid Cup preparation failed:', error);
  process.exitCode = 1;
});
