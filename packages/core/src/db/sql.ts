// The thin SQL surface the store uses. Write SQL with `?` placeholders; the Postgres
// adapter renumbers them to $1, $2, ….
export type Param = string | number | null;
export type Row = Record<string, unknown>;

export interface Sql {
  all<T = Row>(sql: string, params?: Param[]): Promise<T[]>;
  get<T = Row>(sql: string, params?: Param[]): Promise<T | undefined>;
  run(sql: string, params?: Param[]): Promise<number>;
}

export interface Db extends Sql {
  readonly backend: "sqlite" | "postgres";
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
  exec(script: string): Promise<void>;
  close(): Promise<void>;
}
