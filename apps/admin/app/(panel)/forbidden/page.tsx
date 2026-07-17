import { Card } from '@pulse/ui';

export default function Page() {
  return (
    <Card>
      <span className="eyebrow">403</span>
      <h1>Bu alan için yetkiniz yok</h1>
      <p>
        Menü görünürlüğü kolaylık sağlar; nihai yetki kontrolü her zaman API tarafından yapılır.
      </p>
    </Card>
  );
}
