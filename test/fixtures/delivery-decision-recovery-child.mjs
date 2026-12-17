import { startReview } from '../../dist/review.js';

// This clock belongs only to the isolated test review process. It exercises an
// expired original mandate without rewriting its request or waiting 20 minutes.
if (process.env.CLINX_RECOVERY_TEST_NOW)
  Date.now = () => Number(process.env.CLINX_RECOVERY_TEST_NOW);

const review = await startReview(process.argv[2], 'change', {
  allowHostTurns: true,
  codexSocket: process.argv[3],
  allowTaskWrites: true,
});
process.send({ url: review.url });
process.on('message', async (message) => {
  if (message?.type === 'stop') {
    await review.stop();
    process.exit(0);
  }
});
