// The Mac's sound output for the gate, without its input side.
//
// A virtual sound card often has input and output channels in one device. When
// the Simulator plays through such a device, coreaudiod also prepares its input
// streams, and for that it asks for permission to use the microphone. On a Mac
// without a person that question is never answered and playback hangs.
//
//   hold     put an output-only device in front of the default output, print
//            "ready ...", wait for SIGTERM and restore the previous default
//   restore  undo what a killed `hold` left behind
//   status   devices, window owners, and whether the screen may be captured
//
// It changes no permission and no input device.
#include <CoreAudio/CoreAudio.h>
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define GATE_UID CFSTR("xyz.liveview.gate.output")

static AudioObjectPropertyAddress at(AudioObjectPropertySelector selector,
                                     AudioObjectPropertyScope scope) {
  AudioObjectPropertyAddress address = {selector, scope,
                                        kAudioObjectPropertyElementMain};
  return address;
}

static AudioObjectID default_device(AudioObjectPropertySelector which) {
  AudioObjectPropertyAddress address = at(which, kAudioObjectPropertyScopeGlobal);
  AudioObjectID device = kAudioObjectUnknown;
  UInt32 size = sizeof device;
  AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size,
                             &device);
  return device;
}

static OSStatus set_default(AudioObjectPropertySelector which,
                            AudioObjectID device) {
  AudioObjectPropertyAddress address = at(which, kAudioObjectPropertyScopeGlobal);
  return AudioObjectSetPropertyData(kAudioObjectSystemObject, &address, 0, NULL,
                                    sizeof device, &device);
}

static int streams(AudioObjectID device, AudioObjectPropertyScope scope) {
  AudioObjectPropertyAddress address = at(kAudioDevicePropertyStreams, scope);
  UInt32 size = 0;
  if (device == kAudioObjectUnknown ||
      AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size))
    return 0;
  return (int)(size / sizeof(AudioStreamID));
}

static CFStringRef copy_text(AudioObjectID device,
                             AudioObjectPropertySelector which) {
  AudioObjectPropertyAddress address = at(which, kAudioObjectPropertyScopeGlobal);
  CFStringRef text = NULL;
  UInt32 size = sizeof text;
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &text))
    return NULL;
  return text;
}

static AudioObjectID device_with(CFStringRef uid) {
  AudioObjectPropertyAddress address =
      at(kAudioHardwarePropertyTranslateUIDToDevice,
         kAudioObjectPropertyScopeGlobal);
  AudioObjectID device = kAudioObjectUnknown;
  UInt32 size = sizeof device;
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof uid,
                                 &uid, &size, &device))
    return kAudioObjectUnknown;
  return device;
}

static void pause_ms(int milliseconds) { usleep((useconds_t)milliseconds * 1000); }

// The device that a leftover of ours stands in front of.
static AudioObjectID behind(AudioObjectID aggregate) {
  AudioObjectPropertyAddress address =
      at(kAudioAggregateDevicePropertyFullSubDeviceList,
         kAudioObjectPropertyScopeGlobal);
  CFArrayRef parts = NULL;
  UInt32 size = sizeof parts;
  AudioObjectID device = kAudioObjectUnknown;
  if (AudioObjectGetPropertyData(aggregate, &address, 0, NULL, &size, &parts) ||
      !parts)
    return device;
  if (CFArrayGetCount(parts) > 0)
    device = device_with((CFStringRef)CFArrayGetValueAtIndex(parts, 0));
  CFRelease(parts);
  return device;
}

static const AudioObjectPropertySelector kDefaults[2] = {
    kAudioHardwarePropertyDefaultOutputDevice,
    kAudioHardwarePropertyDefaultSystemOutputDevice};

// Returns 0 when nothing of ours is left.
static int restore(void) {
  AudioObjectID ours = device_with(GATE_UID);
  if (ours == kAudioObjectUnknown) return 0;
  AudioObjectID previous = behind(ours);
  for (int i = 0; i < 2; i++)
    if (previous != kAudioObjectUnknown && default_device(kDefaults[i]) == ours)
      set_default(kDefaults[i], previous);
  AudioHardwareDestroyAggregateDevice(ours);
  for (int i = 0; i < 30 && device_with(GATE_UID) != kAudioObjectUnknown; i++)
    pause_ms(100);
  return device_with(GATE_UID) != kAudioObjectUnknown;
}

static CFNumberRef number(int value) {
  return CFNumberCreate(NULL, kCFNumberIntType, &value);
}

// A stacked aggregate is what Audio MIDI Setup calls a multi-output device.
static OSStatus create(CFStringRef part, int say_no_input,
                       AudioObjectID *device) {
  const void *part_keys[] = {CFSTR(kAudioSubDeviceUIDKey),
                             CFSTR(kAudioSubDeviceInputChannelsKey)};
  const void *part_values[] = {part, number(0)};
  CFDictionaryRef one = CFDictionaryCreate(
      NULL, part_keys, part_values, say_no_input ? 2 : 1, &kCFTypeDictionaryKeyCallBacks,
      &kCFTypeDictionaryValueCallBacks);
  const void *list[] = {one};
  const void *keys[] = {CFSTR(kAudioAggregateDeviceUIDKey),
                        CFSTR(kAudioAggregateDeviceNameKey),
                        CFSTR(kAudioAggregateDeviceSubDeviceListKey),
                        CFSTR(kAudioAggregateDeviceMainSubDeviceKey),
                        CFSTR(kAudioAggregateDeviceIsStackedKey),
                        CFSTR(kAudioAggregateDeviceIsPrivateKey)};
  const void *values[] = {GATE_UID,
                          CFSTR("LiveView gate output"),
                          CFArrayCreate(NULL, list, 1, &kCFTypeArrayCallBacks),
                          part,
                          number(1),
                          number(0)};
  CFDictionaryRef description =
      CFDictionaryCreate(NULL, keys, values, 6, &kCFTypeDictionaryKeyCallBacks,
                         &kCFTypeDictionaryValueCallBacks);
  return AudioHardwareCreateAggregateDevice(description, device);
}

static int hold(void) {
  sigset_t wanted;
  sigemptyset(&wanted);
  sigaddset(&wanted, SIGTERM);
  sigaddset(&wanted, SIGINT);
  sigprocmask(SIG_BLOCK, &wanted, NULL);  // undoing must not be interrupted

  if (restore()) printf("warning: an earlier device is still there\n");
  AudioObjectID previous = default_device(kDefaults[0]);
  int inputs = streams(previous, kAudioObjectPropertyScopeInput);
  if (previous == kAudioObjectUnknown) {
    printf("ready none: no default output device\n");
  } else if (!inputs) {
    printf("ready unneeded: the default output has no input streams\n");
  } else {
    CFStringRef part = copy_text(previous, kAudioDevicePropertyDeviceUID);
    AudioObjectID ours = kAudioObjectUnknown;
    OSStatus problem = -1;
    int out = 0, in = 0;
    // A stacked device should have no input anyway; naming that is a hint which
    // an older system may refuse, so the second attempt goes without it.
    for (int hint = 1; part && hint >= 0; hint--) {
      ours = kAudioObjectUnknown;
      problem = create(part, hint, &ours);
      for (int i = 0; !problem && i < 50; i++) {
        if (streams(ours, kAudioObjectPropertyScopeOutput)) break;
        pause_ms(100);
      }
      out = streams(ours, kAudioObjectPropertyScopeOutput);
      in = streams(ours, kAudioObjectPropertyScopeInput);
      if (!problem && out && !in) break;
      if (hint) restore();
    }
    if (problem || !out || in) {
      restore();
      printf("ready failed: error %d, new device with %d output and %d input "
             "streams\n", (int)problem, out, in);
    } else {
      int system_too = default_device(kDefaults[1]) == previous;
      problem = set_default(kDefaults[0], ours);
      if (system_too) set_default(kDefaults[1], ours);
      for (int i = 0; i < 30 && default_device(kDefaults[0]) != ours; i++)
        pause_ms(100);
      if (default_device(kDefaults[0]) != ours) {
        restore();
        printf("ready failed: the default output did not change, error %d\n",
               (int)problem);
      } else {
        printf("ready changed: default output with %d input streams replaced by "
               "one with 0\n", inputs);
      }
    }
  }
  fflush(stdout);
  int received = 0;
  sigwait(&wanted, &received);
  int left = restore();
  printf(left ? "not restored\n" : "restored\n");
  return left;
}

static void show(CFStringRef text) {
  char buffer[256] = "?";
  if (text) CFStringGetCString(text, buffer, sizeof buffer, kCFStringEncodingUTF8);
  printf("%s", buffer);
}

static int status(void) {
  const char *names[] = {"output", "system output", "input"};
  const AudioObjectPropertySelector which[] = {
      kDefaults[0], kDefaults[1], kAudioHardwarePropertyDefaultInputDevice};
  for (int i = 0; i < 3; i++) {
    AudioObjectID device = default_device(which[i]);
    printf("default %s: ", names[i]);
    show(device ? copy_text(device, kAudioObjectPropertyName) : NULL);
    printf(", %d output and %d input streams\n",
           streams(device, kAudioObjectPropertyScopeOutput),
           streams(device, kAudioObjectPropertyScopeInput));
  }
  // A permission prompt is a window of UserNotificationCenter. Owners are
  // listed without any permission; titles would need one and are not read.
  CFArrayRef windows = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
  for (CFIndex i = 0; windows && i < CFArrayGetCount(windows); i++) {
    CFDictionaryRef window =
        (CFDictionaryRef)CFArrayGetValueAtIndex(windows, i);
    CGRect box = CGRectZero;
    CFDictionaryRef bounds =
        (CFDictionaryRef)CFDictionaryGetValue(window, kCGWindowBounds);
    if (bounds) CGRectMakeWithDictionaryRepresentation(bounds, &box);
    printf("window of ");
    show((CFStringRef)CFDictionaryGetValue(window, kCGWindowOwnerName));
    printf(", %.0fx%.0f at %.0f,%.0f\n", box.size.width, box.size.height,
           box.origin.x, box.origin.y);
  }
  if (!windows) printf("windows: not available in this session\n");
  // Only asks; CGRequestScreenCaptureAccess would raise another prompt.
  printf("screen capture: %s\n",
         CGPreflightScreenCaptureAccess() ? "allowed" : "not allowed");
  return 0;
}

int main(int count, char **arguments) {
  const char *command = count == 2 ? arguments[1] : "";
  if (!strcmp(command, "hold")) return hold();
  if (!strcmp(command, "status")) return status();
  if (!strcmp(command, "restore")) {
    int left = restore();
    printf(left ? "not restored\n" : "restored\n");
    return left;
  }
  fprintf(stderr, "usage: gate-audio hold|restore|status\n");
  return 2;
}
