import { Component } from 'react';

/** Shows `fallback(error)` instead of its children when they throw while rendering, so one broken
 * part of a page can't blank the whole page. `resetKey`: a change tries rendering them again. */
export class ErrorBoundary extends Component {
  state = { error: null, resetKey: undefined };

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info?.componentStack);
  }

  render() {
    if (this.state.error) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}
