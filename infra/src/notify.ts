// How a producer asks for a message: one asynchronous invoke of the mail function. The producer's
// own action is already done, so a failure here costs it a log line and never its answer.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

import type { MailEvent } from './mail';

/** The invoke as the SDK types it, narrowed to what a producer sends. */
export type Notifier = {
  invoke(input: {
    FunctionName: string;
    InvocationType: 'Event';
    Payload: string;
  }): Promise<unknown>;
};

export async function notify(lambda: Notifier, event: MailEvent): Promise<void> {
  try {
    const FunctionName = process.env.MAIL_FUNCTION_NAME;
    if (!FunctionName) throw new Error('MAIL_FUNCTION_NAME is not set on this function');
    await lambda.invoke({
      FunctionName,
      InvocationType: 'Event',
      Payload: JSON.stringify(event),
    });
  } catch (err) {
    // The error's name alone: the event it was sent with can hold an address (*Deployment*).
    const name = err instanceof Error ? err.name : typeof err;
    console.error(`notify: ${event.kind} for ${event.userId} was not queued (${name})`);
  }
}

// The SDK sets no timeout, and only warns at one unless told to throw. It retries a timeout too, so
// the attempts together have to end well inside the shortest producer's own, the relay's 5 s. Two,
// since a dropped connection would lose the message and a repeated one only sends it twice.
const lambda = new LambdaClient({
  maxAttempts: 2,
  requestHandler: { requestTimeout: 1_000, throwOnRequestTimeout: true },
});
export const notifier: Notifier = { invoke: (input) => lambda.send(new InvokeCommand(input)) };
