// The house balls on the tray. Weight is real: a light ball is easier to throw fast but gets
// knocked aside by the pins, a heavy one drives through them.
const LB = 0.4536;
export const BALLS = [
  { name: 'Cherry', color: '#e0202e', lb: 14, hook: 1, pace: 1 },
  { name: 'Lagoon', color: '#0fb3b0', lb: 12, hook: 1.1, pace: 1.04 },
  { name: 'Sunset', color: '#f29a18', lb: 10, hook: 0.9, pace: 1.09 },
  { name: 'Violet', color: '#7a48e6', lb: 15, hook: 1.3, pace: 0.97 },
  { name: 'Hot pink', color: '#f0308f', lb: 13, hook: 1.45, pace: 1.0 },
  { name: 'Midnight', color: '#27408f', lb: 16, hook: 0.75, pace: 0.94 },
];
export const mass = (ball) => ball.lb * LB;
/** m/s for a power of 0 to 1. */
export const pace = (ball, power) => (5.6 + 3.9 * power) * ball.pace;
export const hookWord = (ball) => (ball.hook >= 1.3 ? 'big hook' : ball.hook >= 1 ? 'some hook' : 'straight');
