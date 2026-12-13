#import <AVFoundation/AVFoundation.h>
#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>
#include <cmath>
#include <vector>
#include "grade-metal.h"

// Operate directly on the two IOSurface planes of each decoder / encoder buffer.
static const char *planes = R"metal(
// Bake quarter turns into the output like ffmpeg autorotate. Each input
// chroma sample stays paired with its four corresponding luma samples.
inline uint2 orient(uint2 p, uint w, uint h, int turn) {
    if (turn == 1) return uint2(h-1-p.y, p.x);
    if (turn == 2) return uint2(w-1-p.x, h-1-p.y);
    if (turn == 3) return uint2(p.y, w-1-p.x);
    return p;
}
kernel void tone(texture2d<float,access::read> y [[texture(0)]],
                 texture2d<float,access::read> uv [[texture(1)]],
                 texture2d<float,access::write> luma [[texture(2)]],
                 texture2d<float,access::write> chroma [[texture(3)]],
                 device const packed_float3 *cube [[buffer(0)]],
                 constant int &full [[buffer(1)]], constant int &turn [[buffer(2)]], uint2 p [[thread_position_in_grid]]) {
    float2 pair = (uv.read(p).rg*255.f - 128.f)/(full?255.f:224.f);
    float u=pair.x, v=pair.y;
    float3 diff=float3(1.5748f*v,-0.187324f*u-0.468124f*v,1.8556f*u);
    float2 sum=0;
    for (int k=0;k<4;++k) {
        uint2 q=p*2+uint2(k%2,k/2);
        float a=y.read(q).r;
        float3 c=gradePixel(cube,(full?a:(a*255.f-16.f)/219.f)+diff);
        float b=dot(c,float3(.2126f,.7152f,.0722f));
        luma.write(float4((16.f+219.f*b)/255.f),orient(q,y.get_width(),y.get_height(),turn));
        sum+=(c.br-b)/float2(1.8556f,1.5748f);
    }
    chroma.write(float4((128.f+56.f*sum)/255.f,0,1),orient(p,uv.get_width(),uv.get_height(),turn));
}
)metal";

struct Surface {
    CVMetalTextureRef t[4]={};
    bool add(CVMetalTextureCacheRef cache,CVPixelBufferRef frame,int index) {
        for(int i=0;i<2;i++){
            if(CVMetalTextureCacheCreateTextureFromImage(nullptr,cache,frame,nullptr,
               i?MTLPixelFormatRG8Unorm:MTLPixelFormatR8Unorm,CVPixelBufferGetWidthOfPlane(frame,i),
               CVPixelBufferGetHeightOfPlane(frame,i),i,&t[index+i])!=kCVReturnSuccess) return false;
        }
        return true;
    }
    ~Surface(){for(auto x:t)if(x)CFRelease(x);}
};
struct Pair {
    CMSampleBufferRef src=nullptr;
    CVPixelBufferRef dst=nullptr;
    ~Pair(){if(src) CFRelease(src);if(dst) CFRelease(dst);}
};

int main(int argc,char **argv) {
    @autoreleasepool {
        if(argc!=9)return 1;
        NSString *path=[NSString stringWithUTF8String:argv[1]],*out=[NSString stringWithUTF8String:argv[2]];
        int full=atoi(argv[4]),bits=atoi(argv[5]),gop=atoi(argv[6]),from=atoi(argv[7]),to=atoi(argv[8]);
        id<MTLDevice> device=MTLCreateSystemDefaultDevice();
        if(!device)return 2;
        auto table=loadGrade(device,argv[3]);
        if(!table)return 3;
        NSError *err=nil;
        auto lib=[device newLibraryWithSource:[[NSString stringWithUTF8String:gradeSource] stringByAppendingString:[NSString stringWithUTF8String:planes]] options:nil error:&err];
        if(!lib){NSLog(@"%@",err);return 4;}
        auto pipe=[device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"tone"] error:&err];
        auto queue=[device newCommandQueue];
        CVMetalTextureCacheRef cache=nullptr;
        if(!queue||!pipe||CVMetalTextureCacheCreate(nullptr,nil,device,nil,&cache)!=kCVReturnSuccess)return 4;
        AVURLAsset *asset=[AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path] options:@{AVURLAssetPreferPreciseDurationAndTimingKey:@YES}];
        NSArray *tracks=[asset tracksWithMediaType:AVMediaTypeVideo];
        if(tracks.count!=1)return 5;
        AVAssetTrack *track=tracks.firstObject;
        if(CMTimeCompare(track.timeRange.start,kCMTimeZero)!=0)return 5;
        // Accept only rigid rotations. Mirroring, scaling or skew must take
        // the existing decoder path. Translation normalizes the display rect.
        const auto t=track.preferredTransform;
        int turn=0;
        if(t.a==0 && t.b==1 && t.c==-1 && t.d==0) turn=1;
        else if(t.a==-1 && t.b==0 && t.c==0 && t.d==-1) turn=2;
        else if(t.a==0 && t.b==-1 && t.c==1 && t.d==0) turn=3;
        else if(!CGAffineTransformIsIdentity(t)) return 5;
        int w=track.naturalSize.width,h=track.naturalSize.height;
        if(w<=0||h<=0||w>4096||h>4096||w%2||h%2||track.naturalTimeScale<=0)return 5;
        auto reader=[[AVAssetReader alloc]initWithAsset:asset error:&err];
        const OSType fmt=full?kCVPixelFormatType_420YpCbCr8BiPlanarFullRange:kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
        NSDictionary* (^options)(OSType)=^NSDictionary*(OSType f){return @{(id)kCVPixelBufferPixelFormatTypeKey:@(f),(id)kCVPixelBufferMetalCompatibilityKey:@YES,(id)kCVPixelBufferIOSurfacePropertiesKey:@{}};};
        AVAssetReaderTrackOutput *source=[AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:options(fmt)];
        source.alwaysCopiesSampleData=NO;
        [reader addOutput:source];
        CMTime start=CMTimeMake(from,1);
        // AVAssetReader truncates a straddling sample to the range start.
        // Read a second of preroll and discard it to preserve the first PTS.
        if(to>from) reader.timeRange=CMTimeRangeMake(CMTimeMake(MAX(0,from-1),1),CMTimeMake(to-MAX(0,from-1),1));
        auto writer=[[AVAssetWriter alloc]initWithURL:[NSURL fileURLWithPath:out] fileType:AVFileTypeMPEG4 error:&err];
        if(!writer||!reader)return 6;
        writer.movieTimeScale=track.naturalTimeScale;
        NSDictionary *config=@{AVVideoCodecKey:AVVideoCodecTypeH264,AVVideoWidthKey:@(turn%2?h:w),AVVideoHeightKey:@(turn%2?w:h),
            AVVideoCompressionPropertiesKey:@{AVVideoAverageBitRateKey:@(bits),AVVideoMaxKeyFrameIntervalKey:@(gop),AVVideoAllowFrameReorderingKey:@NO,AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel},
            AVVideoColorPropertiesKey:@{AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,AVVideoTransferFunctionKey:(id)kCVImageBufferTransferFunction_sRGB,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2}};
        AVAssetWriterInput *sink=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:config];
        sink.mediaTimeScale=track.naturalTimeScale;
        auto adaptor=[AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:sink sourcePixelBufferAttributes:options(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)];
        [writer addInput:sink];
        if(![reader startReading]||![writer startWriting])return 7;
        [writer startSessionAtSourceTime:start];
        int num=0;
        for(;;) @autoreleasepool {
            Pair pair;
            pair.src=[source copyNextSampleBuffer];
            if(!pair.src)break;
            CMTime pts=CMSampleBufferGetPresentationTimeStamp(pair.src);
            if(CMTimeCompare(pts,start)<0) continue;
            auto src=CMSampleBufferGetImageBuffer(pair.src);
            if(!src||CVPixelBufferGetWidth(src)!=w||CVPixelBufferGetHeight(src)!=h||CVPixelBufferGetPixelFormatType(src)!=fmt)return 8;
            while(!sink.readyForMoreMediaData){
                if(writer.status!=AVAssetWriterStatusWriting)return 9;
                usleep(600);
            }
            if(!adaptor.pixelBufferPool||CVPixelBufferPoolCreatePixelBuffer(nullptr,adaptor.pixelBufferPool,&pair.dst)!=kCVReturnSuccess)return 10;
            Surface span;
            if(CVPixelBufferGetWidth(pair.dst)!=(turn%2?h:w)||CVPixelBufferGetHeight(pair.dst)!=(turn%2?w:h))return 11;
            if(!span.add(cache,src,0)||!span.add(cache,pair.dst,2))return 11;
            auto command=[queue commandBuffer];auto enc=[command computeCommandEncoder];
            [enc setComputePipelineState:pipe];
            [enc setBuffer:table offset:0 atIndex:0];
            [enc setBytes:&full length:sizeof(full) atIndex:1];
            [enc setBytes:&turn length:sizeof(turn) atIndex:2];
            for(int i=0;i<4;i++) [enc setTexture:CVMetalTextureGetTexture(span.t[i]) atIndex:i];
            [enc dispatchThreads:MTLSizeMake(w/2,h/2,1) threadsPerThreadgroup:MTLSizeMake(16,8,1)];
            [enc endEncoding];[command commit];[command waitUntilCompleted];
            if(command.status!=MTLCommandBufferStatusCompleted||![adaptor appendPixelBuffer:pair.dst withPresentationTime:pts])return 12;
            if(++num%15==0){printf("%d\n",num);fflush(stdout);}
        }
        if(!num||reader.status!=AVAssetReaderStatusCompleted)return 13;
        [sink markAsFinished];
        dispatch_semaphore_t finished=dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(finished);}];
        dispatch_semaphore_wait(finished,DISPATCH_TIME_FOREVER);
        CFRelease(cache);
        return writer.status==AVAssetWriterStatusCompleted ? 0 : 14;
    }
}
