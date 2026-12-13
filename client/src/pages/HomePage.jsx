import { BeliefForm } from '../components/idea-input/BeliefForm.jsx';
import { DiscoverFeed } from '../components/discover/DiscoverFeed.jsx';

export function HomePage() {
  return (
    <div className="home-page">
      <section className="hero">
        <p className="tagline">
          <span className="tagline-lead">State any belief.</span>{' '}
          <span className="tagline-punch">We'll prove you right.</span>
        </p>
        <BeliefForm />
      </section>
      <DiscoverFeed />
    </div>
  );
}
