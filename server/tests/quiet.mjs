// Loaded before every test file. Many tests make a service fail on purpose (a rejected key, SMTP
// down, too many receipts) and the code under test logs that, as it should in production. Those
// expected messages are hidden so a test run shows only results; SLIDES_TEST_LOGS=1 shows them.
if (!process.env.SLIDES_TEST_LOGS)
  for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};
