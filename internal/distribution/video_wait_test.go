package distribution

import "konkit/internal/media"

// Tests with every video place taken need no waiting.
func init() { media.VideoWait = 0 }
