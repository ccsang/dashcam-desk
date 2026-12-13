#include <stdint.h>

typedef struct {
    double seconds;
    double duration;
    double width;
    double height;
    uint64_t seek_id;
    int ready;
    int frame_ready;
    int failed;
    int seeking;
    int advancing;
    int ended;
    int visible;
} EvidenceNativePlayerState;

void *evidence_native_player_open(uintptr_t window, const char *path, uintptr_t callback);
void evidence_native_player_layout(void *handle, double x, double y, double width, double height,
                                   double videoX, double videoY, double videoWidth, double videoHeight, int visible);
void evidence_native_player_play(void *handle, int play);
void evidence_native_player_mute(void *handle, int mute);
void evidence_native_player_seek(void *handle, double seconds, uint64_t seek_id);
EvidenceNativePlayerState evidence_native_player_state(void *handle);
double evidence_native_player_presented_time(void *handle);
void evidence_native_player_close(void *handle);
