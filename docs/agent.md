# The Agent

The Agent turns a sentence into a plan. It builds the plan from live data, reads it back and waits for your yes. Your wallet still signs every transaction, and a typed or spoken "yes" never signs by itself.

## Try it

```text
Buy $100 worth of ETH when the price drops 5%
DCA $500 into ETH over the next 7 days
Create an OCO order for ETH
```

It also answers read-only questions, such as `status`, `markets`, `top gainers`, `compare ETH and BTC`, `holding ETH`, `tokens` or `order 3`. `estimate` gives a quote and sends nothing.

It understands English, Bangla, Banglish, Hindi and Hinglish.

## What it never does

- It never writes a price, a balance or a fee from memory. Those come from live data.
- It never skips the read-back. Anything an AI model suggests must pass the same strict command parser first.
- If the operator turns an AI model on, the model never sees your address or keys. It gets your question, your recent messages, what is on screen, live market figures and, unless you switch sharing off, a rounded summary of your portfolio.

## Voice

Where voice is switched on, the microphone sends a short clip to be transcribed. The audio is not stored. Replies can be read aloud and are muted by default.

## Strategy Studio

A strategy is saved data, not a program. Write it as a sentence or build it with the form; both give the same result. Tactora checks it and blocks or warns before you activate it. Activating shows one confirmation card, and your wallet signs. **Strategy History** keeps a log of every change and fill. Orders cannot be paused on chain, so **Pause** cancels the open orders and keeps your rules.
