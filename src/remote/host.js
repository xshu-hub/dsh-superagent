import { contribution, packageName } from './client.js'

export const TYPERT = {
  package: packageName,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  get invocations() { return contribution.descriptors },
}
