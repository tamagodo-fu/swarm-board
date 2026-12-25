// `?`: the keys and what each place is for.
import { Dialog } from "@astryxdesign/core/Dialog";
import { Kbd } from "@astryxdesign/core/Kbd";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { S, set } from "./store.ts";

const KEYS: Array<[string, string]> = [
  ["Enter", "主ボタン(進める・完了・修正など)を押す。⌘↵ も同じで、入力欄では ⌘↵。コメントは agent へのプロンプトになる"],
  ["a", "質問の選択肢を選ぶ(a〜g)"],
  ["r", "棄却。次の手は agent が考え、必要ならあなたに聞く"],
  ["d", "完了済み(もう終わっている)"],
  ["x", "アーカイブ(タスクごとやめる)"],
  ["l", "後回し。Inbox の最後に回す(「後回し」と話しかけても同じ)"],
  ["z", "直前の操作を元に戻す。送信は承認から 8 秒間取り消せる"],
  ["Esc", "Board で開いたタスクを閉じる(入力欄では、まず入力欄から抜ける)"],
  ["⌘F", "タスクの検索。上のバーの検索ボックスに移る(題名・説明・定義・output・ラベルを、その場で探す)"],
  ["alt+1", "サイドバーの画面を開く。上から 1: Inbox、2: Board、3: Initiatives、4: Pulse(入力欄では記号の入力のままなので、先に Esc)"],
  ["ctrl+1", "Inbox の右の一覧で、上から 1 番目のタスクを選ぶ(ctrl+9 で 9 番目まで)。行の番号がキー。入力欄からも効く。weekly report の下書きを直している間は、alt と ctrl の数字は効かない"],
  ["?", "このヘルプ"],
];
const PLACES: Array<[string, string]> = [
  ["Inbox", "Chief of Staff が、あなたに要るものを 1 件ずつ出す。片付けると次が出る。キーは、右の一覧から選んだカードがあればそのカードに、無ければ順に出ているカードに効き、効くカードにだけ表示される。作業中・送信中のタスクを選んでいる間は、判断のキーはどのカードにも効かない。自分でタスクを選んだ後も、判断すれば次が下に出る。「次の判断に戻る」か「再開して」で呼び戻せる。「〇〇どうなってる?」と聞くと、状況と、あなたに求めることを答える。"],
  ["Board", "全体を見渡す場所。List と切り替えられる。カードを開くと右に経緯が出て、作業中の agent に指示を送ったり、止めたりできる。状態は、ドラッグか状態のボタンで、どこからどこへでも動かせる(ふつうの行き先はボタンの上側)。作業中のタスクを動かすと agent は止まる。In Review → In Progress と、コメントを付けた Done → In Progress は差し戻し。それ以外から In Progress に置いたタスクでは agent を起こさない(起こすには Todo へ)。"],
  ["列", "Draft(定義の承認待ち・あなた)/ On Hold(今は動かさない)/ Todo(実行待ち)/ In Progress(実行中)/ In Review(納品前レビュー・あなた)/ Done。Archived(アーカイブ)は Board では数だけ。On Hold・Done・Archived は、最終更新の新しい順に 10 件まで出し、残りは「さらに表示」で開く。"],
  ["Org", "左上で切り替える別の世界。Inbox・Chief of Staff・board がすべて切り替わる。"],
];

export function Help() {
  return (
    <Dialog isOpen={S.helpOpen} onOpenChange={(o) => set({ helpOpen: o })} width="40rem" padding={6}>
      <VStack gap={4} {...({ "data-testid": "help" } as object)}>
        <Heading level={2}>人がやること</Heading>
        <Text>output の定義を決めることと、output そのものに FB すること。過程は agent に任せる。</Text>
        <MetadataList title={<Heading level={3}>操作(どこでも同じ)</Heading>}>
          {KEYS.map(([k, v]) => (
            <MetadataListItem key={k} label={k}>
              <Kbd keys={k} /> <Text>{v}</Text>
            </MetadataListItem>
          ))}
        </MetadataList>
        <MetadataList title={<Heading level={3}>場所</Heading>}>
          {PLACES.map(([k, v]) => (
            <MetadataListItem key={k} label={k}>
              <Text>{v}</Text>
            </MetadataListItem>
          ))}
        </MetadataList>
      </VStack>
    </Dialog>
  );
}
