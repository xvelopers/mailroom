interface RelayEnv {
  MAILROOM_INGRESS_URL: string;
  MAILROOM_RELAY_SECRET: string;
}

export default {
  async email(message, env) {
    const authorization = `Bearer ${env.MAILROOM_RELAY_SECRET}`;
    const blocked = message.canBeForwarded === false || message.headers?.has('X-Mailroom-Forwarded');
    const response = await fetch(env.MAILROOM_INGRESS_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization,
        'x-mailroom-forwarding': blocked ? 'blocked' : '1',
        'content-type': 'message/rfc822',
        'x-mailroom-to': message.to,
        'x-mailroom-from': message.from,
      },
      body: message.raw,
    });
    if (response.status === 422) {
      message.setReject('Address does not exist');
      return;
    }
    if (!response.ok) throw new Error('Mailroom could not accept this message');
    if (blocked || response.status !== 200) return;

    // The main Worker has already accepted the original. Never retry SMTP for a failed copy or report.
    try {
      const { id, destinations } = await response.json<{ id: string; destinations: string[] }>();
      if (typeof id !== 'string' || !Array.isArray(destinations) || !destinations.length || destinations.length > 5) return;
      const results = await Promise.all(destinations.map(async (destination) => {
        try {
          await message.forward(destination, new Headers({ 'X-Mailroom-Forwarded': '1' }));
          return { destination, ok: true };
        } catch {
          return { destination, ok: false };
        }
      }));
      const report = await fetch(env.MAILROOM_INGRESS_URL + '/forward-results', {
        method: 'POST', redirect: 'manual', headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ id, results }),
      });
      if (!report.ok) console.error('Mailroom did not accept forwarding results');
    } catch {
      console.error('Mailroom forwarding results unavailable');
    }
  },
} satisfies ExportedHandler<RelayEnv>;
