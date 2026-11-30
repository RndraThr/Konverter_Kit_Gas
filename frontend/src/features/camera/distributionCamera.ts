/** Camera of the distribution photo slots on a phone; a computer always uses the Konkit camera. */
export type DistributionCamera = 'phone' | 'konkit'

const KEY = 'konkit.distribution-camera'

export function loadDistributionCamera(): DistributionCamera {
  try {
    return localStorage.getItem(KEY) === 'konkit' ? 'konkit' : 'phone'
  } catch {
    return 'phone'
  }
}

export function saveDistributionCamera(camera: DistributionCamera): void {
  try {
    localStorage.setItem(KEY, camera)
  } catch {
    // Private browsing: the default stays.
  }
}

/** Whether a tap on "Buka kamera" opens the phone's own camera app. */
export function usesPhoneCamera(): boolean {
  return loadDistributionCamera() === 'phone' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}
