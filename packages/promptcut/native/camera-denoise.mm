// Optional macOS Dev accelerator for the camera finish. The two FFmpeg stages
// exchange raw 4:2:0 NUT packets. Keep the packet timestamps, including the
// first offset of a partial or variable-rate phone recording.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <vector>
#include "grade-metal.h"
#include <cmath>
extern "C" {
#include <libavformat/avformat.h>
}

static const char *source = R"metal(
#include <metal_stdlib>
using namespace metal;

// Same search/patch radii and sigma as nlmeans=s=3:p=5:r=9:pc=3:rc=5.
// A thread owns a 4x4 group of pixels. Slide the patch sum horizontally
// then vertically, sharing all but one row/column between adjacent pixels.
template<int P, int R>
void filterTile(device const uchar *a, device uchar *b, int w, int h, int x, int y) {
    constexpr int side = 4 + 2 * P;
    float4 sum[4] = {}, weights[4] = {};
    float pixels[side][side];
    for (int j = 0; j < side; ++j) {
        int row = clamp(y + j - P, 0, h - 1) * w;
        for (int k = 0; k < side; ++k)
            pixels[j][k] = a[row + clamp(x + k - P, 0, w - 1)];
    }
    for (int dy = -R; dy <= R; ++dy) for (int dx = -R; dx <= R; ++dx) {
        float4 rows[side], values[4];
        for (int j = 0; j < side; ++j) {
            float neighbor[side], square[side];
            int row = clamp(y + j - P + dy, 0, h - 1) * w;
            for (int k = 0; k < side; ++k) {
                neighbor[k] = a[row + clamp(x + k - P + dx, 0, w - 1)];
                float delta = neighbor[k] - pixels[j][k];
                square[k] = delta * delta;
            }
            if (j >= P && j < P + 4)
                values[j-P] = float4(neighbor[P], neighbor[P+1], neighbor[P+2], neighbor[P+3]);
            float first = 0;
            for (int k = 0; k <= 2*P; ++k) first += square[k];
            rows[j].x = first;
            for (int k = 1; k < 4; ++k) rows[j][k] = rows[j][k-1] + square[k+2*P] - square[k-1];
        }
        float4 distance = 0;
        for (int j = 0; j <= 2*P; ++j) distance += rows[j];
        for (int j = 0; j < 4; ++j) {
            if (j) distance += rows[j+2*P] - rows[j-1];
            float4 weight = exp(-distance / 900.f);
            weights[j] += weight;
            sum[j] += weight * values[j];
        }
    }
    for (int j = 0; j < 4 && y+j < h; ++j)
        for (int k = 0; k < 4 && x+k < w; ++k)
            b[(y+j)*w + x+k] = uchar(clamp(sum[j][k] / weights[j][k] + 0.5f, 0.f, 255.f));
}

kernel void apply709(device const uchar *a [[buffer(0)]], device uchar *b [[buffer(1)]],
                     constant int2 &size [[buffer(2)]], device const packed_float3 *cube [[buffer(3)]],
                     constant int &full [[buffer(4)]], uint2 p [[thread_position_in_grid]]) {
    int w=size.x, n=w*size.y, i=p.y*(w/2)+p.x, j=2*(p.y*w+p.x);
    float u=(float(a[n+i])-128.f)/(full?255.f:224.f), v=(float(a[n+n/4+i])-128.f)/(full?255.f:224.f);
    float3 diff=float3(1.5748f*v,-0.187324f*u-0.468124f*v,1.8556f*u);
    float2 chroma=0;
    for (int k=0;k<4;++k) {
        int off=j+(k/2)*w+k%2;
        float luma=full?float(a[off])/255.f:(float(a[off])-16.f)/219.f;
        float3 c=gradePixel(cube,luma+diff);
        float y=dot(c,float3(.2126f,.7152f,.0722f));
        b[off]=uchar(round(16.f+219.f*y));
        chroma += (c.br-y)/float2(1.8556f,1.5748f);
    }
    b[n+i]=uchar(round(128.f+56.f*chroma.x));
    b[n+n/4+i]=uchar(round(128.f+56.f*chroma.y));
}

kernel void denoise(device const uchar *a [[buffer(0)]], device uchar *b [[buffer(1)]],
                    constant int2 &size [[buffer(2)]], uint2 p [[thread_position_in_grid]]) {
    const int w = size.x, h = size.y, x = p.x*4, y = p.y*4;
    if (y < h) {
        filterTile<2,4>(a, b, w, h, x, y);
    } else {
        const int plane = ((w/2 + 3)/4)*4;
        const int offset = w*h + (x >= plane ? w*h/4 : 0);
        filterTile<1,2>(a+offset, b+offset, w/2, h/2, x%plane, y-((h+3)/4)*4);
    }
}
)metal";

struct Slot {
    AVPacket *packet = av_packet_alloc();
    id<MTLBuffer> input, output;
    id<MTLCommandBuffer> command;
};

// One job per process. A failed stage exits nonzero so the caller discards
// the partial file and retries the original source with FFmpeg alone.
int main(int argc, char **argv) {
    @autoreleasepool {
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device || ![device supportsFamily:MTLGPUFamilyApple4]) return 1;
        // The loader only accepts normalized 3D color tables.
        bool grading = argc == 3;
        const bool combined = grading && !strcmp(argv[1], "--clean-grade");
        int full = grading && !strcmp(argv[1], "--grade-full");
        if (argc != 1 && (!grading || (!combined && !full && strcmp(argv[1], "--grade-tv")))) return 10;
        id<MTLBuffer> table = grading ? loadGrade(device,argv[2]) : nil;
        if (grading && !table) return 10;
        NSError *error = nil;
        auto library = [device newLibraryWithSource:[[NSString stringWithUTF8String:gradeSource] stringByAppendingString:[NSString stringWithUTF8String:source]] options:nil error:&error];
        if (!library) return 2;
        auto pipeline = [device newComputePipelineStateWithFunction:[library newFunctionWithName:(grading && !combined ? @"apply709" : @"denoise")] error:&error];
        id<MTLComputePipelineState> finish = combined ? [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"apply709"] error:&error] : nil;
        if (combined && !finish) return 2;
        auto queue = [device newCommandQueue];
        if (!pipeline || !queue) return 2;

        AVFormatContext *input = nullptr, *output = nullptr;
        if (avformat_open_input(&input, "pipe:0", av_find_input_format("nut"), nullptr) < 0 ||
            avformat_find_stream_info(input, nullptr) < 0 || input->nb_streams != 1) return 3;
        AVStream *video = input->streams[0];
        AVCodecParameters *params = video->codecpar;
        int width = params->width, height = params->height;
        if (params->codec_id != AV_CODEC_ID_RAWVIDEO || params->format != AV_PIX_FMT_YUV420P ||
            width <= 0 || height <= 0 || width > 4096 || height > 4096 || width%2 || height%2) return 3;
        if (avformat_alloc_output_context2(&output, nullptr, "nut", "pipe:1") < 0) return 4;
        AVStream *result = avformat_new_stream(output, nullptr);
        if (!result || avcodec_parameters_copy(result->codecpar, params) < 0) return 4;
        result->time_base = video->time_base;
        result->avg_frame_rate = video->avg_frame_rate;
        if (avio_open(&output->pb, "pipe:1", AVIO_FLAG_WRITE) < 0 ||
            avformat_write_header(output, nullptr) < 0) return 4;

        const int bytes = width * height * 3 / 2;
        const int size[2] = {width, height};
        const MTLSize grid = grading && !combined ? MTLSizeMake(width/2,height/2,1) : MTLSizeMake(2*((width/2+3)/4), (height+3)/4 + (height/2+3)/4, 1);
        // Both passes use one command buffer on the same serial queue.
        id<MTLBuffer> clean = combined ? [device newBufferWithLength:bytes options:MTLResourceStorageModePrivate] : nil;
        if (combined && !clean) return 5;
        Slot slots[2];
        for (auto &slot : slots) {
            slot.input = [device newBufferWithLength:bytes options:MTLResourceStorageModeShared];
            slot.output = [device newBufferWithLength:bytes options:MTLResourceStorageModeShared];
            if (!slot.packet || !slot.input || !slot.output) return 5;
        }
        auto flush = [&](Slot &slot) {
            [slot.command waitUntilCompleted];
            if (slot.command.status != MTLCommandBufferStatusCompleted) return false;
            memcpy(slot.packet->data, slot.output.contents, bytes);
            av_packet_rescale_ts(slot.packet, video->time_base, result->time_base);
            return av_interleaved_write_frame(output, slot.packet) >= 0;
        };
        int sent = 0, written = 0;
        for (;;) {
            @autoreleasepool {
                auto &slot = slots[sent % 2];
                if (sent - written == 2) {
                    if (!flush(slot)) return 6;
                    ++written;
                }
                int err = av_read_frame(input, slot.packet);
                if (err == AVERROR_EOF) break;
                if (err < 0 || slot.packet->size != bytes || av_packet_make_writable(slot.packet) < 0) return 7;
                memcpy(slot.input.contents, slot.packet->data, bytes);
                slot.command = [queue commandBuffer];
                auto enc = [slot.command computeCommandEncoder];
                if (!enc) return 8;
                [enc setComputePipelineState:pipeline];
                [enc setBuffer:slot.input offset:0 atIndex:0];
                [enc setBuffer:(combined ? clean : slot.output) offset:0 atIndex:1];
                [enc setBytes:size length:sizeof(size) atIndex:2];
                if (grading && !combined) {
                    [enc setBuffer:table offset:0 atIndex:3];
                    [enc setBytes:&full length:sizeof(full) atIndex:4];
                }
                [enc dispatchThreads:grid threadsPerThreadgroup:MTLSizeMake(16, 8, 1)];
                [enc endEncoding];
                if (combined) {
                    auto look = [slot.command computeCommandEncoder];
                    if (!look) return 8;
                    [look setComputePipelineState:finish];
                    [look setBuffer:clean offset:0 atIndex:0];
                    [look setBuffer:slot.output offset:0 atIndex:1];
                    [look setBytes:size length:sizeof(size) atIndex:2];
                    [look setBuffer:table offset:0 atIndex:3];
                    [look setBytes:&full length:sizeof(full) atIndex:4];
                    [look dispatchThreads:MTLSizeMake(width/2,height/2,1) threadsPerThreadgroup:MTLSizeMake(16,8,1)];
                    [look endEncoding];
                }
                [slot.command commit];
                ++sent;
            }
        }
        while (written < sent) if (!flush(slots[written++ % 2])) return 6;
        if (!sent || av_write_trailer(output) < 0 || avio_closep(&output->pb) < 0) return 9;
        for (auto &slot : slots) av_packet_free(&slot.packet);
        avformat_close_input(&input);
        avformat_free_context(output);
        return 0;
    }
}
