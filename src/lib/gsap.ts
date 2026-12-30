import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

// One registration for every scroll-driven section. Only the landing page's chunk imports this.
gsap.registerPlugin(ScrollTrigger)

export { gsap, ScrollTrigger }
