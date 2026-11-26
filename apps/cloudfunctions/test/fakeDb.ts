import type {DbApi, DbCollection, DbDocRef, DbQuery, DbTransaction, Doc, DocData} from '../src/runtime/types'

// 内存版文档数据库：只实现云函数里实际用到的子集。
// 语义对齐真实 SDK 的这几点：文档不存在时 doc().get() 抛错；update 不存在的文档返回 updated: 0；
// set 是整文档替换；add / set 会检查唯一索引；command.inc 是原子自增。

type Op = {__op: 'inc'; value: number} | {__op: 'in'; values: unknown[]}

const isOp = (value: unknown): value is Op => !!value && typeof value === 'object' && '__op' in (value as Record<string, unknown>)

const clone = <T>(value: T): T =>
  typeof structuredClone === 'function' ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T)

const compare = (a: unknown, b: unknown): number => {
  const left = a instanceof Date ? a.getTime() : a
  const right = b instanceof Date ? b.getTime() : b
  if (left === right) return 0
  if (left === undefined || left === null) return -1
  if (right === undefined || right === null) return 1
  return (left as number | string) > (right as number | string) ? 1 : -1
}

export interface FakeDb extends DbApi {
  dump(collection: string): Doc[]
  seed(collection: string, docs: DocData[]): Doc[]
}

interface CollectionState {
  docs: Map<string, Doc>
}

export function createFakeDb(options: {unique?: Record<string, string[]>} = {}): FakeDb {
  const uniqueFields = options.unique ?? {}
  const state = new Map<string, CollectionState>()
  let seq = 0
  const nextId = () => `id_${++seq}`

  const collectionState = (name: string): CollectionState => {
    let current = state.get(name)
    if (!current) {
      current = {docs: new Map()}
      state.set(name, current)
    }
    return current
  }

  const assertUnique = (name: string, candidate: Doc) => {
    for (const field of uniqueFields[name] ?? []) {
      const value = candidate[field]
      if (value === undefined || value === null) continue
      for (const doc of collectionState(name).docs.values()) {
        if (doc._id !== candidate._id && doc[field] === value) throw new Error(`DUPLICATE_${field.toUpperCase()}`)
      }
    }
  }

  const applyOps = (target: Doc, data: DocData) => {
    for (const [key, value] of Object.entries(data)) {
      if (isOp(value)) {
        if (value.__op === 'inc') target[key] = Number(target[key] ?? 0) + value.value
        continue
      }
      target[key] = value
    }
  }

  class Query implements DbQuery {
    constructor(
      protected readonly name: string,
      protected readonly condition: DocData = {},
      protected readonly ordering?: {field: string; direction: 'asc' | 'desc'},
      protected readonly max?: number
    ) {}

    where(condition: DocData): DbQuery {
      return new Query(this.name, {...this.condition, ...condition}, this.ordering, this.max)
    }

    orderBy(field: string, direction: 'asc' | 'desc'): DbQuery {
      return new Query(this.name, this.condition, {field, direction}, this.max)
    }

    limit(count: number): DbQuery {
      return new Query(this.name, this.condition, this.ordering, count)
    }

    protected matched(): Doc[] {
      const docs = [...collectionState(this.name).docs.values()].filter(doc =>
        Object.entries(this.condition).every(([key, expected]) => {
          if (isOp(expected)) return expected.__op === 'in' && expected.values.includes(doc[key])
          return doc[key] === expected
        })
      )
      if (this.ordering) {
        const {field, direction} = this.ordering
        docs.sort((left, right) => compare(left[field], right[field]) * (direction === 'asc' ? 1 : -1))
      }
      return this.max === undefined ? docs : docs.slice(0, this.max)
    }

    async get(): Promise<{data: Doc[]}> {
      return {data: this.matched().map(clone)}
    }

    async count(): Promise<{total: number}> {
      return {total: this.matched().length}
    }
  }

  class Collection implements DbCollection {
    private readonly base: Query

    constructor(private readonly name: string) {
      this.base = new Query(name)
    }

    where(condition: DocData): DbQuery {
      return this.base.where(condition)
    }

    orderBy(field: string, direction: 'asc' | 'desc'): DbQuery {
      return this.base.orderBy(field, direction)
    }

    limit(count: number): DbQuery {
      return this.base.limit(count)
    }

    get(): Promise<{data: Doc[]}> {
      return this.base.get()
    }

    count(): Promise<{total: number}> {
      return this.base.count()
    }

    doc(id: string): DbDocRef {
      const name = this.name
      return {
        async get() {
          const doc = collectionState(name).docs.get(id)
          if (!doc) throw new Error('DOCUMENT_NOT_FOUND')
          return {data: clone(doc)}
        },
        async set({data}) {
          const doc: Doc = {...clone(data), _id: id}
          assertUnique(name, doc)
          collectionState(name).docs.set(id, doc)
          return {_id: id}
        },
        async update({data}) {
          const doc = collectionState(name).docs.get(id)
          if (!doc) return {stats: {updated: 0}}
          const next = clone(doc)
          applyOps(next, data)
          assertUnique(name, next)
          collectionState(name).docs.set(id, next)
          return {stats: {updated: 1}}
        },
        async remove() {
          collectionState(name).docs.delete(id)
          return {}
        }
      }
    }

    async add({data}: {data: DocData}): Promise<{_id: string}> {
      const doc: Doc = {...clone(data), _id: nextId()}
      assertUnique(this.name, doc)
      collectionState(this.name).docs.set(doc._id, doc)
      return {_id: doc._id}
    }
  }

  const db: FakeDb = {
    collection: (name: string) => new Collection(name),
    command: {
      inc: (value: number): Op => ({__op: 'inc', value}),
      in: (values: unknown[]): Op => ({__op: 'in', values})
    },
    serverDate: () => new Date(),
    // 测试里不做隔离与回滚：事务体按顺序直接落到同一个内存库。
    // 生产语义由真实数据库保证；这里只用来跑通「多步写」的代码路径。
    runTransaction: async <T>(work: (transaction: DbTransaction) => Promise<T>): Promise<T> =>
      work({collection: (name: string) => ({doc: (id: string) => new Collection(name).doc(id)})}),
    dump: (name: string) => [...collectionState(name).docs.values()].map(clone),
    seed: (name: string, docs: DocData[]) =>
      docs.map(input => {
        const doc: Doc = {...clone(input), _id: typeof input._id === 'string' ? input._id : nextId()}
        assertUnique(name, doc)
        collectionState(name).docs.set(doc._id, doc)
        return clone(doc)
      })
  }

  return db
}
