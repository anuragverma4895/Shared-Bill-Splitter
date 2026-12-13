import { createRootRoute, Outlet } from '@tanstack/react-router'
import { Component, type ErrorInfo, type ReactNode } from 'react'

type BoundaryState = { error: Error | null }

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled application error', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <main className="content">
          <section className="card center" role="alert">
            <h2>Something went wrong</h2>
            <p className="hint">{this.state.error.message || 'An unexpected error occurred.'}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
          </section>
        </main>
      )
    }
    return this.props.children
  }
}

export const Route = createRootRoute({
  component: () => (
    <AppErrorBoundary>
      <Outlet />
    </AppErrorBoundary>
  ),
})
