// お問い合わせの内容から「どんな悩みか」「何を持っていくか」「何を聞くか」を自動でまとめる
// （キーワードによる分析。AIのキーを設定すると、別にAIの要約も付きます）

export const SITE = 'https://paper-host-2026.github.io/take-yamanashi-site/';

export const INDUSTRIES = {
  ramen: { label: 'ラーメン店', works: ['works/ramen-1.jpg', 'works/ramen-2.jpg'] },
  izakaya: { label: '居酒屋・飲食店', works: ['works/izakaya-nagomi.jpg'] },
  soba: { label: 'そば・和食', works: ['works/soba-seifuan.jpg'] },
  bakery: { label: 'パン屋・カフェ', works: [] },
  flower: { label: '花屋', works: ['works/flower-lueur.jpg'] },
  salon: { label: '美容室・サロン', works: ['works/salon-lumiere.jpg'] },
  seikotsu: { label: '整骨院・治療院', works: ['works/seikotsuin-midori.jpg', 'works/seikotsuin-sakura.jpg'] },
  auto: { label: '車屋・整備工場', works: ['works/auto-garage.jpg'] },
  ryokan: { label: '旅館・宿', works: ['works/ryokan-matsukaze.jpg'] },
  winery: { label: 'ワイナリー・酒屋', works: ['works/winery-hoshizora.jpg'] },
  other: { label: 'その他', works: [] },
};

// 悩みのパターン（上から順に判定）
const NEEDS = [
  {
    key: 'inquiry', label: '問い合わせ対応（AI受付）',
    words: ['電話', '問い合わせ', '問合せ', 'お問合せ', 'DM', 'ＤＭ', '返信', '返事', '質問', '聞かれる', '対応に追われ'],
    case: 'ramen',
    materials: [['具体例：ラーメン店の問い合わせ対応', '#cases'], ['Takeの相談窓口（この管理アプリ）を実際に見せる', null], ['公式LINEの構築（19,800円）の説明', null]],
    questions: ['問い合わせは1日に何件くらい、どの時間帯に多いか', 'よく聞かれる質問ベスト3', '今は電話・LINE・DMのどれが多いか'],
  },
  {
    key: 'reservation', label: '予約・キャンセル対策（リマインド）',
    words: ['予約', 'キャンセル', 'ドタキャン', '無断', '来ない', '空き枠', '予約表'],
    case: 'salon',
    materials: [['具体例：美容室の予約リマインド', '#cases']],
    questions: ['今の予約の受け方（電話・LINE・紙）', '無断キャンセルは月に何件くらいか', '前日の確認連絡をしているか'],
  },
  {
    key: 'stock', label: '仕込み・在庫・発注',
    words: ['在庫', '発注', '仕込み', '売れ残り', 'ロス', '廃棄', '品切れ', '欠品', '仕入れ'],
    case: 'bakery',
    materials: [['具体例：パン屋の仕込み量の目安', '#cases'], ['定型アプリ（在庫管理）19,800円', 'app/#price'], ['業務アプリの見本', 'unagi/premium/operations.html']],
    questions: ['在庫や売れ残りを今どう記録しているか', '品目の数', '発注・仕込みを決めているのは誰か'],
  },
  {
    key: 'shift', label: 'シフト・スタッフ管理',
    words: ['シフト', 'スタッフ', 'バイト', 'パート', '人手', '勤怠', '休み希望', '出勤'],
    case: 'shift',
    materials: [['具体例：シフト作り', '#cases'], ['定型アプリ（シフト管理）19,800円', 'app/#price']],
    questions: ['スタッフの人数', 'シフト作りに月何時間かかっているか', '希望の集め方（LINE・紙など）'],
  },
  {
    key: 'report', label: '売上・SNSの数字のまとめ',
    words: ['売上', '集計', '数字', '分析', 'インスタ', 'Instagram', 'SNS', 'フォロワー', '集客', 'お客さんが減', '客数'],
    case: 'report',
    materials: [['具体例：毎週の数字のまとめ', '#cases']],
    questions: ['売上をどこに記録しているか（レジ・ノート・Excel）', 'SNSは誰がどれくらい更新しているか', '一番知りたい数字は何か'],
  },
  {
    key: 'web', label: 'ホームページ',
    words: ['ホームページ', 'HP', 'ＨＰ', 'サイト', 'ネット', '検索', 'Google', 'グーグル', '地図', 'メニュー表', '古い'],
    materials: [['ホームページの料金プラン（比較表）', 'web/#price'], ['うなぎ屋の3プラン見本', 'web/#unagi-compare']],
    questions: ['今のホームページの有無と、困っていること', '載せたい情報（メニュー・写真・予約）', '月にどれくらい更新したいか'],
  },
  {
    key: 'app', label: '業務アプリ',
    words: ['アプリ', '紙', 'エクセル', 'Excel', '手書き', 'ノート', '管理が大変', '効率'],
    materials: [['アプリ開発のページ（定型19,800円・オーダー）', 'app/'], ['業務アプリの見本', 'unagi/premium/operations.html']],
    questions: ['紙やExcelでやっている作業の一覧', 'その作業を誰が、いつやっているか', '使っている端末（スマホ・タブレット・PC）'],
  },
];

const BASE_QUESTIONS = ['お店の1日の流れ', '一番時間がかかっている作業と、そのために使っている時間', '今使っている道具（紙・LINE・Excel・レジなど）'];

const norm = s => String(s || '').normalize('NFKC');

export function analyze(inq) {
  const text = norm(`${inq.message || ''} ${inq.shop || ''}`);
  const hits = [];
  for (const n of NEEDS) {
    const found = n.words.filter(w => text.includes(norm(w)));
    if (found.length) hits.push({ n, found });
  }
  if (inq.interest === 'web' && !hits.some(h => h.n.key === 'web')) hits.push({ n: NEEDS.find(x => x.key === 'web'), found: ['（相談の種類：ホームページ）'] });
  if (inq.interest === 'app' && !hits.some(h => h.n.key === 'app')) hits.push({ n: NEEDS.find(x => x.key === 'app'), found: ['（相談の種類：アプリ）'] });

  const ind = INDUSTRIES[inq.industry] || INDUSTRIES.other;
  const link = p => (p ? SITE + p : null);

  const materials = [];
  const seen = new Set();
  const add = (label, path) => { if (seen.has(label)) return; seen.add(label); materials.push({ label, url: link(path) }); };
  for (const { n } of hits) for (const [l, p] of n.materials) add(l, p);
  if (ind.works.length) add(`${ind.label}の制作例（デザインカンプ）`, ind.works[0]);
  add('名刺と、料金表を印刷したもの', null);
  add('スマホ（このアプリとサイトの具体例をその場で見せる）', null);

  const questions = [...BASE_QUESTIONS];
  for (const { n } of hits) for (const q of n.questions) if (!questions.includes(q)) questions.push(q);

  // 提案の方向
  const keys = hits.map(h => h.n.key);
  const ideas = [];
  if (keys.includes('inquiry')) ideas.push('AI受付（LINEの自動返事＋必要なものだけ通知）');
  if (keys.includes('reservation')) ideas.push('予約の前日リマインド＋空き枠お知らせの下書き');
  if (keys.includes('stock')) ideas.push('在庫・仕込みの入力アプリ＋翌朝の目安通知');
  if (keys.includes('shift')) ideas.push('シフト希望フォーム＋AIのシフト案');
  if (keys.includes('report')) ideas.push('毎週の数字まとめをLINEで');
  if (keys.includes('web')) ideas.push(keys.some(k => ['inquiry', 'reservation'].includes(k)) ? 'ホームページ：プレミアム（LINE連携込み）が合いそう' : 'ホームページ：スタンダードから');
  if (keys.includes('app') && !keys.some(k => ['stock', 'shift'].includes(k))) ideas.push('業務アプリ：まず定型（19,800円）で合うか確認');
  if (!ideas.length) ideas.push('まだ悩みがはっきりしないので、面談で1日の流れから聞く');

  const urgent = /急ぎ|至急|すぐ|今月|今週|早め/.test(text);
  return {
    needs: hits.map(h => ({ key: h.n.key, label: h.n.label, because: h.found.slice(0, 3) })),
    industry: ind.label,
    ideas,
    materials,
    questions: questions.slice(0, 8),
    urgent,
  };
}

// お客さんに送る返信の下書き
export function replyDraft(inq, slots, method) {
  const name = inq.name ? `${inq.name}様` : 'ご担当者様';
  const shop = inq.shop ? `（${inq.shop}）` : '';
  const how = { visit: 'お店に伺って', online: 'オンラインで', line: 'LINEで' }[method || inq.method] || '';
  const list = slots.length ? slots.map((s, i) => `${'①②③④⑤'[i]} ${s.label}`).join('\n') : '（候補日はこちらで調整してご連絡します）';
  return `${name}${shop}

お問い合わせありがとうございます。Take（たけ）です。
内容を拝見しました。${how}30分〜1時間ほど、お話を聞かせていただけませんか。

ご都合のよい日時を、番号で返信いただけると助かります。
${list}

ほかの日時がよければ、遠慮なく教えてください。
よろしくお願いいたします。

Take Design Yamanashi　たけ`;
}
