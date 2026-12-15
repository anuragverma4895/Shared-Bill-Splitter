import { createFileRoute } from '@tanstack/react-router'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import {
  ApiError,
  addMemberApi,
  type Balance,
  type Bill,
  createBillApi,
  createHomeApi,
  fetchBalances,
  fetchBills,
  fetchHome,
  type Home,
  type HomeSummary,
  parseDollarsToCents,
  payShareApi,
  readStorage,
  removeStorage,
  writeStorage,
} from '../api'
import '../styles/global.css'

export const Route = createFileRoute('/')({ component: Dashboard })

const ACTIVE_HOME_KEY = 'splitter-home'
const SAVED_HOMES_KEY = 'splitter-homes'

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)

function loadSavedHomes(): HomeSummary[] {
  const raw = readStorage('local', SAVED_HOMES_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is HomeSummary =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as HomeSummary).id === 'string' &&
        typeof (item as HomeSummary).name === 'string',
    )
  } catch {
    return []
  }
}

function saveHomeList(homes: HomeSummary[]) {
  writeStorage('local', SAVED_HOMES_KEY, JSON.stringify(homes))
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function Dashboard() {
  const [homeId, setHomeId] = useState(() => readStorage('local', ACTIVE_HOME_KEY) ?? '')
  const [savedHomes, setSavedHomes] = useState<HomeSummary[]>(() => loadSavedHomes())
  const [home, setHome] = useState<Home | null>(null)
  const [bills, setBills] = useState<Bill[]>([])
  const [balances, setBalances] = useState<Balance[]>([])
  const [homeName, setHomeName] = useState('')
  const [memberName, setMemberName] = useState('')
  const [billTitle, setBillTitle] = useState('')
  const [billAmount, setBillAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<'overview' | 'bills' | 'members'>('overview')

  const refreshSeqRef = useRef(0)
  const refreshAbortRef = useRef<AbortController | null>(null)

  const rememberHome = useCallback((summary: HomeSummary) => {
    setSavedHomes((prev) => {
      const next = [summary, ...prev.filter((item) => item.id !== summary.id)].slice(0, 8)
      saveHomeList(next)
      return next
    })
  }, [])

  const refresh = useCallback(
    async (id: string) => {
      refreshAbortRef.current?.abort()
      const controller = new AbortController()
      refreshAbortRef.current = controller
      const seq = ++refreshSeqRef.current

      setLoading(true)
      setLoadFailed(false)
      setError('')

      try {
        const [loadedHome, loadedBills, loadedBalances] = await Promise.all([
          fetchHome(id, controller.signal),
          fetchBills(id, controller.signal),
          fetchBalances(id, controller.signal),
        ])
        if (seq !== refreshSeqRef.current) return
        setHome(loadedHome)
        setBills(loadedBills)
        setBalances(loadedBalances)
        rememberHome({ id: loadedHome.id, name: loadedHome.name })
      } catch (e) {
        if (isAbortError(e) || seq !== refreshSeqRef.current) return
        setLoadFailed(true)
        setError(e instanceof Error ? e.message : 'Unable to load home')
      } finally {
        if (seq === refreshSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [rememberHome],
  )

  useEffect(() => {
    if (homeId) {
      void refresh(homeId)
    } else {
      refreshAbortRef.current?.abort()
    }
    return () => {
      refreshAbortRef.current?.abort()
    }
  }, [homeId, refresh])

  const switchHome = (id: string) => {
    if (id) {
      writeStorage('local', ACTIVE_HOME_KEY, id)
    } else {
      removeStorage('local', ACTIVE_HOME_KEY)
    }
    setHomeId(id)
    setHome(null)
    setBills([])
    setBalances([])
    setLoadFailed(false)
    setError('')
    setNotice('')
  }

  const leaveBrokenHome = () => {
    setSavedHomes((prev) => {
      const next = prev.filter((item) => item.id !== homeId)
      saveHomeList(next)
      return next
    })
    switchHome('')
  }

  async function perform(key: string, action: () => Promise<void>) {
    setBusy(key)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy('')
    }
  }

  const createHome = (event: FormEvent) => {
    event.preventDefault()
    void perform('home', async () => {
      const result = await createHomeApi(homeName)
      setHomeName('')
      rememberHome(result)
      switchHome(result.id)
      setNotice('Home created successfully')
    })
  }

  const addMember = (event: FormEvent) => {
    event.preventDefault()
    if (!homeId) return
    void perform('member', async () => {
      await addMemberApi(homeId, memberName)
      setMemberName('')
      await refresh(homeId)
      setNotice('Member added successfully')
    })
  }

  const createBill = (event: FormEvent) => {
    event.preventDefault()
    if (!homeId) return
    void perform('bill', async () => {
      const cents = parseDollarsToCents(billAmount)
      if (cents === null) {
        throw new Error('Enter a positive amount with up to two decimal places')
      }
      await createBillApi(homeId, billTitle, cents)
      setBillTitle('')
      setBillAmount('')
      await refresh(homeId)
      setNotice('Bill split successfully')
    })
  }

  const pay = (billId: string, shareId: string) => {
    void perform(`pay-${shareId}`, async () => {
      // Keep the same Idempotency-Key across retries of the same share payment attempt.
      const keyName = `splitter-payment-${shareId}`
      const key = readStorage('session', keyName) ?? crypto.randomUUID()
      writeStorage('session', keyName, key)

      try {
        const updatedShare = await payShareApi(billId, shareId, key)
        removeStorage('session', keyName)
        setBills((prev) =>
          prev.map((bill) =>
            bill.id === billId
              ? {
                  ...bill,
                  shares: bill.shares.map((s) =>
                    s.id === shareId ? { ...s, paidAt: updatedShare.paidAt } : s,
                  ),
                }
              : bill,
          ),
        )
        await refresh(homeId)
        setNotice('Share marked as paid')
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          removeStorage('session', keyName)
          await refresh(homeId)
        }
        throw e
      }
    })
  }

  const total = balances.reduce((n, b) => n + b.outstandingCents, 0)
  const paidShares = bills
    .flatMap((b) => b.shares)
    .filter((share) => share.amountCents === 0 || share.paidAt).length
  const allShares = bills.reduce((n, b) => n + b.shares.length, 0)
  const memberNameById = (id: string) => home?.members.find((m) => m.id === id)?.name ?? 'Member'

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">◈</span>
          <span>
            homesplit<span className="brand-dot">.</span>
            <small>SHARED FINANCES</small>
          </span>
        </div>
        <div className="nav-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          <button
            type="button"
            className={tab === 'overview' ? 'nav active' : 'nav'}
            onClick={() => setTab('overview')}
          >
            <span>◫</span> Overview
          </button>
          <button
            type="button"
            className={tab === 'bills' ? 'nav active' : 'nav'}
            onClick={() => setTab('bills')}
          >
            <span>▤</span> Bills & expenses
          </button>
          <button
            type="button"
            className={tab === 'members' ? 'nav active' : 'nav'}
            onClick={() => setTab('members')}
          >
            <span>♙</span> Members
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="avatar">H</div>
          <span>
            {home?.name ?? 'Shared home'}
            <br />
            <small>Workspace</small>
          </span>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span className="breadcrumb">
            Workspace <span>/</span>{' '}
            {tab === 'overview' ? 'Overview' : tab === 'bills' ? 'Bills & expenses' : 'Members'}
          </span>
          <div className="topbar-actions">
            {savedHomes.length > 1 && (
              <select
                aria-label="Switch home"
                className="home-select"
                value={homeId}
                onChange={(e) => switchHome(e.target.value)}
              >
                {savedHomes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
            {homeId && (
              <button type="button" className="btn btn-light" onClick={() => switchHome('')}>
                + New home
              </button>
            )}
            <button
              type="button"
              className="btn btn-light"
              onClick={() => homeId && void refresh(homeId)}
              disabled={loading || !homeId}
            >
              {loading ? '↻ Loading…' : '↻ Refresh'}
            </button>
          </div>
        </header>
        <main className="content">
          <div className="intro">
            <div>
              <div className="eyebrow">YOUR SHARED SPACE</div>
              <h1>
                {home?.name ?? 'Shared Bill Splitter'} <span className="wave">✳</span>
              </h1>
              <p>Every expense accounted for. Every split made simple.</p>
            </div>
            <div className="status">
              <span className="status-dot" /> {home ? 'Workspace active' : 'Get started'}
            </div>
          </div>
          {error && (
            <div className="alert error" role="alert">
              <span>!</span>
              {error}
              <button type="button" onClick={() => setError('')} aria-label="Dismiss error">
                ×
              </button>
            </div>
          )}
          {notice && (
            <div className="alert success" role="status">
              <span>✓</span>
              {notice}
              <button type="button" onClick={() => setNotice('')} aria-label="Dismiss message">
                ×
              </button>
            </div>
          )}
          {!homeId ? (
            <section className="card welcome">
              <div className="welcome-graphic">⌂</div>
              <h2>Create your first home</h2>
              <p>
                Start by naming your shared space. Then add members and split your first bill.
              </p>
              <form onSubmit={createHome} className="inline-form">
                <label htmlFor="home-name">Home name</label>
                <div className="form-row">
                  <input
                    id="home-name"
                    placeholder="e.g. Apartment 4B"
                    value={homeName}
                    onChange={(e) => setHomeName(e.target.value)}
                    maxLength={160}
                    required
                  />
                  <button type="submit" className="btn btn-primary" disabled={busy === 'home'}>
                    {busy === 'home' ? 'Creating…' : 'Create home →'}
                  </button>
                </div>
              </form>
              {savedHomes.length > 0 && (
                <div className="recent-homes">
                  <span className="eyebrow">RECENT HOMES</span>
                  <div className="recent-home-list">
                    {savedHomes.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="btn btn-light"
                        onClick={() => switchHome(item.id)}
                      >
                        {item.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          ) : loading && !home ? (
            <div className="card center" role="status">
              Loading workspace…
            </div>
          ) : loadFailed && !home ? (
            <section className="card welcome" role="alert">
              <div className="welcome-graphic">!</div>
              <h2>Unable to load workspace</h2>
              <p>{error || 'The server could not load this home right now.'}</p>
              <div className="recovery-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void refresh(homeId)}
                >
                  Retry
                </button>
                <button type="button" className="btn btn-light" onClick={leaveBrokenHome}>
                  Create or switch home
                </button>
              </div>
            </section>
          ) : (
            <div className="dashboard">
              {(tab === 'overview' || tab === 'bills') && (
                <div className="stats">
                  <div className="stat-card">
                    <div className="stat-label">
                      TOTAL OUTSTANDING <span>↗</span>
                    </div>
                    <div className="stat-number">{money(total)}</div>
                    <p>Across all unpaid shares</p>
                    <div className="stat-decoration" />
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">
                      TOTAL BILLS <span>▤</span>
                    </div>
                    <div className="stat-number">{bills.length.toString().padStart(2, '0')}</div>
                    <p>Expenses tracked</p>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">
                      MEMBERS <span>♙</span>
                    </div>
                    <div className="stat-number">
                      {(home?.members.length ?? 0).toString().padStart(2, '0')}
                    </div>
                    <p>Sharing this home</p>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">
                      SHARES SETTLED <span>✓</span>
                    </div>
                    <div className="stat-number">
                      {allShares ? Math.round((paidShares / allShares) * 100) : 0}
                      <small>%</small>
                    </div>
                    <p>
                      {paidShares} of {allShares} settled
                    </p>
                  </div>
                </div>
              )}
              <div className="columns">
                <div className="primary-column">
                  {tab !== 'members' && (
                    <section className="card panel">
                      <div className="panel-heading">
                        <div>
                          <span className="eyebrow">EXPENSE TRACKER</span>
                          <h2>Bills</h2>
                        </div>
                        <span className="pill">{bills.length} bills</span>
                      </div>
                      {bills.length === 0 ? (
                        <div className="empty">
                          <div className="empty-icon">▤</div>
                          <h3>No bills yet</h3>
                          <p>Create your first bill to see who owes what.</p>
                        </div>
                      ) : (
                        <div className="bill-list">
                          {bills.map((bill) => (
                            <article className="bill" key={bill.id}>
                              <div className="bill-top">
                                <div className="bill-symbol">↗</div>
                                <div className="bill-title">
                                  <h3>{bill.title}</h3>
                                  <span>{bill.shares.length} members · Equal split</span>
                                </div>
                                <strong>{money(bill.totalCents)}</strong>
                              </div>
                              <div className="shares">
                                {bill.shares.map((share) => (
                                  <div className="share" key={share.id}>
                                    <div className="person">
                                      <span className="person-avatar">
                                        {memberNameById(share.memberId).charAt(0).toUpperCase()}
                                      </span>
                                      <span>{memberNameById(share.memberId)}</span>
                                    </div>
                                    <span className="share-amount">{money(share.amountCents)}</span>
                                    {share.amountCents === 0 ? (
                                      <span className="paid-tag">No amount due</span>
                                    ) : share.paidAt ? (
                                      <span className="paid-tag">✓ Paid</span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="pay-btn"
                                        disabled={busy !== ''}
                                        onClick={() => pay(bill.id, share.id)}
                                      >
                                        {busy === `pay-${share.id}` ? 'Processing…' : 'Mark paid'}
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
                  )}
                  {tab !== 'bills' && (
                    <section className="card panel">
                      <div className="panel-heading">
                        <div>
                          <span className="eyebrow">PEOPLE & BALANCES</span>
                          <h2>Member balances</h2>
                        </div>
                        <span className="pill">{balances.length} people</span>
                      </div>
                      {balances.length === 0 ? (
                        <div className="empty compact">
                          No members yet. Add someone to get started.
                        </div>
                      ) : (
                        <div className="balance-list">
                          {balances.map((b) => (
                            <div className="balance" key={b.memberId}>
                              <span className="person-avatar big">
                                {b.name.charAt(0).toUpperCase()}
                              </span>
                              <div className="balance-person">
                                <strong>{b.name}</strong>
                                <small>
                                  {b.outstandingCents ? 'Outstanding balance' : 'All settled up'}
                                </small>
                              </div>
                              <strong className={b.outstandingCents ? 'balance-value' : 'zero'}>
                                {money(b.outstandingCents)}
                              </strong>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  )}
                </div>
                <div className="secondary-column">
                  {tab !== 'bills' && (
                    <section className="card panel action-panel">
                      <div className="panel-heading">
                        <div>
                          <span className="eyebrow">GROW YOUR GROUP</span>
                          <h2>Add a member</h2>
                        </div>
                      </div>
                      <p className="hint">Add a person to this home's member list.</p>
                      <form onSubmit={addMember}>
                        <label htmlFor="member-name">Member name</label>
                        <input
                          id="member-name"
                          value={memberName}
                          onChange={(e) => setMemberName(e.target.value)}
                          placeholder="e.g. Asha Sharma"
                          maxLength={160}
                          required
                        />
                        <button
                          type="submit"
                          className="btn btn-primary full"
                          disabled={busy !== ''}
                        >
                          {busy === 'member' ? 'Adding…' : '+ Add member'}
                        </button>
                      </form>
                    </section>
                  )}
                  {tab !== 'members' && (
                    <section className="card panel action-panel">
                      <div className="panel-heading">
                        <div>
                          <span className="eyebrow">NEW EXPENSE</span>
                          <h2>Create a bill</h2>
                        </div>
                      </div>
                      <p className="hint">Automatically split equally across members.</p>
                      <form onSubmit={createBill}>
                        <label htmlFor="bill-title">Bill description</label>
                        <input
                          id="bill-title"
                          placeholder="e.g. Monthly electricity"
                          value={billTitle}
                          onChange={(e) => setBillTitle(e.target.value)}
                          maxLength={160}
                          required
                        />
                        <label htmlFor="bill-amount">Amount (USD)</label>
                        <div className="input-money">
                          <span>$</span>
                          <input
                            id="bill-amount"
                            type="number"
                            min="0.01"
                            step="0.01"
                            placeholder="0.00"
                            value={billAmount}
                            onChange={(e) => setBillAmount(e.target.value)}
                            required
                          />
                        </div>
                        <div className="info-box">
                          {home?.members.length
                            ? `◎ Split evenly between ${home.members.length} members. Extra cents assigned in member order.`
                            : '◎ Add at least one member first to split a bill.'}
                        </div>
                        <button
                          type="submit"
                          className="btn btn-primary full"
                          disabled={busy !== '' || !home?.members.length}
                        >
                          {busy === 'bill' ? 'Creating…' : '+ Create & split bill'}
                        </button>
                      </form>
                    </section>
                  )}
                  <div className="tip">
                    <div className="tip-icon">✦</div>
                    <div>
                      <strong>Keep everything in sync</strong>
                      <p>
                        Shares are saved to the database. Payment updates can be retried safely if
                        a request is interrupted.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
          <footer>
            Made for simpler shared living <span className="footer-sep">·</span> HomeSplit © 2026
          </footer>
        </main>
      </div>
    </div>
  )
}
