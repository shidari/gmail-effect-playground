import 'dotenv/config';
import { google, gmail_v1 } from 'googleapis';
import * as fs from 'fs';
import * as readline from 'readline';
import { Effect, Console } from 'effect';

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const TOKEN_PATH = 'token.json';
const CREDENTIALS_PATH = 'secrets.json';

async function main() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    console.error('credentials.json が見つかりません。');
    console.error('Google Cloud Console から OAuth 2.0 クライアントIDをダウンロードしてください。');
    process.exit(1);
  }

  const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
  const { client_secret, client_id, redirect_uris } = credentials.installed || credentials.web;

  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);

  if (fs.existsSync(TOKEN_PATH)) {
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    oAuth2Client.setCredentials(token);
  } else {
    await getNewToken(oAuth2Client);
  }

  await listMessages(oAuth2Client);
}

async function getNewToken(oAuth2Client: InstanceType<typeof google.auth.OAuth2>) {
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
  });

  console.log('以下のURLをブラウザで開いて認証してください:');
  console.log(authUrl);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise<void>((resolve, reject) => {
    rl.question('認証後に表示されるコードを入力してください: ', async (code) => {
      rl.close();
      try {
        const { tokens } = await oAuth2Client.getToken(code);
        oAuth2Client.setCredentials(tokens);
        fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens));
        console.log('トークンを保存しました:', TOKEN_PATH);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function listMessages(auth: InstanceType<typeof google.auth.OAuth2>) {
  const gmail = google.gmail({ version: 'v1', auth });
  const TARGET_COUNT = 2000;

  const ids: string[] = [];
  let pageToken: string | undefined;

  while (ids.length < TARGET_COUNT) {
    const res = await gmail.users.messages.list({
      userId: 'me',
      maxResults: Math.min(500, TARGET_COUNT - ids.length),
      pageToken,
    });

    const messages = res.data.messages || [];
    ids.push(...messages.map(msg => msg.id!));
    pageToken = res.data.nextPageToken ?? undefined;

    console.log(`ID取得中: ${ids.length}件`);
    if (!pageToken) break;
  }

  const fetchMessage = (id: string, index: number) =>
    Effect.gen(function* () {
      yield* Console.log(`[${index + 1}/${ids.length}] Fetching ${id}...`);
      const result = yield* Effect.tryPromise({
        try: () => gmail.users.messages.get({
          userId: 'me',
          id,
          format: 'metadata',
          metadataHeaders: ['Subject', 'From', 'Date'],
        }),
        catch: (error) => new Error(`Failed to fetch ${id}: ${error}`),
      });
      return result;
    });

  const effects = ids.map((id, index) => fetchMessage(id, index));

  const program = Effect.all(effects, { concurrency: 5 });

  const results = await Effect.runPromise(program);

  const data = results.map(res => {
    const headers = res.data.payload?.headers || [];
    return {
      id: res.data.id,
      subject: headers.find(h => h.name === 'Subject')?.value || '(件名なし)',
      from: headers.find(h => h.name === 'From')?.value || '(送信者不明)',
      date: headers.find(h => h.name === 'Date')?.value || '',
    };
  });

  fs.writeFileSync('output.json', JSON.stringify(data, null, 2));
  console.log(`output.json に ${data.length}件 保存しました`);
}

main().catch(console.error);
