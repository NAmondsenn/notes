import { Component, type ReactNode } from 'react'

/** Shows a way back if something unexpected breaks, instead of a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error(error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="empty crash">
        <h1>Something went wrong</h1>
        <p>Your notes are saved on this device. Reload to carry on.</p>
        <button type="button" className="btn is-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    )
  }
}
