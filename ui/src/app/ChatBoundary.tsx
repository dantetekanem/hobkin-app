import { Component, type ReactNode } from 'react'

const afterHotUpdate = new Set<() => void>()

export function retryFailedChats() {
  for (const retry of [...afterHotUpdate]) retry()
}

import.meta.hot?.on('vite:afterUpdate', retryFailedChats)

interface State {
  failed: boolean
}

/** Keep a failure in the chat from taking the canvas down with it. */
export class ChatBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    window.hobkinRecovery?.record('chat', error)
  }

  componentDidMount() {
    afterHotUpdate.add(this.tryAgainIfFailed)
  }

  componentWillUnmount() {
    afterHotUpdate.delete(this.tryAgainIfFailed)
  }

  private tryAgain = () => this.setState({ failed: false })

  private tryAgainIfFailed = () => {
    if (this.state.failed) this.tryAgain()
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p role="alert" className="font-heading text-[20px] font-semibold">Chat could not be drawn</p>
        <button type="button" className="rounded-md border border-border px-4 py-2 text-sm hover:bg-accent" onClick={this.tryAgain}>
          Try again
        </button>
      </div>
    )
  }
}
