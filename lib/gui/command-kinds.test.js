import { describe, expect, it } from 'vitest';
import { detectSlackPost } from './command-kinds.js';

const HOOK = 'https://hooks.slack.com/services/T000/B000/XXXX';

describe('detectSlackPost', () => {
  it('reads the message and webhook from a hand-written curl post', () => {
    expect(detectSlackPost(`curl -X POST -H 'Content-type: application/json' --data '{"text":"We are taking communion now."}' ${HOOK}\n\n`))
      .toEqual({ text: 'We are taking communion now.', webhookUrl: HOOK });
  });

  it('accepts common variations', () => {
    const post = { text: 'Hi "there"', webhookUrl: HOOK };
    expect(detectSlackPost(`# say hi\ncurl -sS -XPOST -d '{"text":"Hi \\"there\\""}' "${HOOK}"`)).toEqual(post);
    expect(detectSlackPost(`curl --silent --request=post \\\n  --header "Content-Type: application/json" \\\n  --data-raw '{"text":"Hi \\"there\\""}' -m 10 ${HOOK}`)).toEqual(post);
    expect(detectSlackPost(`curl -X POST --data "{\\"text\\":\\"Hi \\\\\\"there\\\\\\"\\"}" ${HOOK}`)).toEqual(post);
  });

  it('leaves anything else alone', () => {
    const line = `curl -X POST --data '{"text":"Hi"}' ${HOOK}`;
    for (const body of [
      `${line}\necho done`,
      `${line} > /dev/null`,
      `${line} && say done`,
      `${line} &`,
      `curl -X POST --data '{"text":"Hi $USER"}' "$SLACK_URL"`,
      `curl -X POST --data "{\\"text\\":\\"$1\\"}" ${HOOK}`,
      `curl -X GET --data '{"text":"Hi"}' ${HOOK}`,
      `curl -X POST -H 'Authorization: Bearer x' --data '{"text":"Hi"}' ${HOOK}`,
      `curl -X POST --data '{"text":"Hi","channel":"#general"}' ${HOOK}`,
      `curl -X POST --data '{"blocks":[]}' ${HOOK}`,
      `curl -X POST --data '{"text":""}' ${HOOK}`,
      `curl -X POST --data @message.json ${HOOK}`,
      `curl -X POST --data '{"text":"Hi"}' https://example.com/hook`,
      `curl -X POST --data '{"text":"Hi"}' ${HOOK} ${HOOK}`,
      `curl -k -X POST --data '{"text":"Hi"}' ${HOOK}`,
      `curl -X POST --data 'not json' ${HOOK}`,
      `wget --post-data '{"text":"Hi"}' ${HOOK}`,
      'echo "record" | nc 10.1.32.129 9993',
      '',
    ]) {
      expect(detectSlackPost(body), body).toBeNull();
    }
  });
});
