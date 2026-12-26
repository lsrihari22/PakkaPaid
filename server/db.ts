import pg from 'pg'

pg.types.setTypeParser(20, Number)
pg.types.setTypeParser(1082, (value) => value)

export type Db = pg.Pool
export type Tx = pg.PoolClient
export type Queryable = Db | Tx

export function createPool(connectionString: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 10_000 })
  pool.on('error', (error) => console.error('Database connection lost:', error.message))
  return pool
}

export async function many<T extends object>(db: Queryable, sql: string, values: unknown[] = []): Promise<T[]> {
  return (await db.query<T & pg.QueryResultRow>(sql, values)).rows
}

export async function one<T extends object>(db: Queryable, sql: string, values: unknown[] = []): Promise<T | undefined> {
  return (await many<T>(db, sql, values))[0]
}

export async function transaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect()
  let broken: Error | undefined
  const onError = (error: Error) => {
    broken = error
  }
  tx.on('error', onError)
  try {
    await tx.query('begin')
    const result = await work(tx)
    await tx.query('commit')
    return result
  } catch (error) {
    await tx.query('rollback').catch(onError)
    throw error
  } finally {
    tx.off('error', onError)
    tx.release(broken)
  }
}
