// One forward decode. All media times in the manifest refer to the presentation timeline.
// Work on IOSurfaces end to end. The host owns the audio mix, mux and fallback.
#import <AVFoundation/AVFoundation.h>
#import <Metal/Metal.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>
#include <unistd.h>
#include <memory>
#include <pthread.h>

static const char *shader = R"MSL(
#include <metal_stdlib>
using namespace metal;
struct Settings {float left,top,scale,flip; int px,py,cx,cy; int grade,full;};

float3 applyGrade(texture3d<float, access::read> lut, float3 rgb) {
    float3 p = saturate(rgb)*float(lut.get_width()-1);
    uint3 base = uint3(p);
    float3 d = fract(p);
    // Tetrahedral interpolation, with vertices ordered by the fractional components.
    uint i = d.r >= d.g ? (d.r >= d.b ? 0 : 2) : (d.g >= d.b ? 1 : 2);
    uint k = d.r < d.g ? (d.r < d.b ? 0 : 2) : (d.g < d.b ? 1 : 2);
    uint j = 3-i-k;
    uint3 hi = min(base+1, lut.get_width()-1);
    uint3 a = base, b = hi;
    a[i] = hi[i]; b[k] = base[k];
    return lut.read(base).rgb*(1-d[i]) + lut.read(a).rgb*(d[i]-d[j]) +
           lut.read(b).rgb*(d[j]-d[k]) + lut.read(hi).rgb*d[k];
}
kernel void paint(texture2d<float> luma [[texture(0)]], texture2d<float> chroma [[texture(1)]],
                  texture2d<float,access::write> yout [[texture(2)]], texture2d<float,access::write> uvout [[texture(3)]],
                  texture3d<float,access::read> table [[texture(4)]],
                  texture2d<float,access::read> page [[texture(5)]], texture2d<float,access::read> sub [[texture(6)]],
                  constant Settings &s [[buffer(0)]], uint2 group [[thread_position_in_grid]]) {
    constexpr sampler linear(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 size = float2(yout.get_width(),yout.get_height());
    float2 sum = 0;
    for(uint y=0;y<2;y++) for(uint x=0;x<2;x++){
        uint2 xy=group*2+uint2(x,y);
        float2 p=(float2(xy)+0.5-float2(s.left,s.top))/(size*s.scale);
        if(s.flip<0)p.x=1-p.x;
        float v=luma.sample(linear,p).x;
        float2 c=chroma.sample(linear,p).rg-128.0/255;
        if(!s.full){ v=(v*255-16)/219; c*=255.0/224; }
        float3 color = saturate(float3(v+1.5748*c.y,v-0.187324*c.x-0.468124*c.y,v+1.8556*c.x));
        if(s.grade) color=saturate(applyGrade(table,color));
        float4 over=page.read(xy-uint2(s.px,s.py)), title=sub.read(xy-uint2(s.cx,s.cy));
        color=color*(1-over.a)+over.rgb;
        color=saturate(color*(1-title.a)+title.rgb);
        float Y=dot(color,float3(.2126,.7152,.0722));
        yout.write(float4((16+219*Y)/255),xy);
        sum+=float2(color.b-Y,color.r-Y);
    }
    uvout.write(float4((128+sum*(56.0/float2(1.8556,1.5748)))/255,0,0),group);
}
)MSL";

struct Settings { float left,top,scale,flip; int px,py,cx,cy,grade,full; };
static void require(bool ok, NSString *why, NSError *e=nil) {
    if (!ok) { fprintf(stderr,"mac-export: %s %s\n",why.UTF8String, e?e.localizedDescription.UTF8String:""); exit(2); }
}
static id<MTLDevice> gpu;
static CVMetalTextureCacheRef cache;
static id<MTLTexture> texture(NSDictionary *item) {
    NSString *file = item[@"file"];
    if(!file || file==(id)NSNull.null) {
        auto d=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:1 height:1 mipmapped:NO];
        auto t=[gpu newTextureWithDescriptor:d];
        uint32_t zero=0;
        [t replaceRegion:MTLRegionMake2D(0,0,1,1) mipmapLevel:0 withBytes:&zero bytesPerRow:4];
        return t;
    }
    NSData *data=[NSData dataWithContentsOfFile:file options:NSDataReadingMappedIfSafe error:nullptr];
    require(data!=nil,@"Missing texture");
    if(item[@"size"]){
        NSUInteger n=[item[@"size"] unsignedIntegerValue];
        require(n>=2 && n<=129 && data.length==n*n*n*16,@"Incorrect color table");
        MTLTextureDescriptor *d=[MTLTextureDescriptor new];
        d.textureType=MTLTextureType3D; d.width=d.height=d.depth=n;
        d.pixelFormat=MTLPixelFormatRGBA32Float;
        id<MTLTexture> t=[gpu newTextureWithDescriptor:d];
        require(t!=nil,@"Color texture allocation failed");
        [t replaceRegion:MTLRegionMake3D(0,0,0,n,n,n) mipmapLevel:0 slice:0 withBytes:data.bytes bytesPerRow:n*16 bytesPerImage:n*n*16];
        return t;
    }
    CGImageSourceRef src=CGImageSourceCreateWithData((__bridge CFDataRef)data,nullptr);
    require(src!=nullptr,@"Invalid overlay");
    CGImageRef image=CGImageSourceCreateImageAtIndex(src,0,nullptr);
    require(image!=nullptr,@"Invalid image");
    size_t w=CGImageGetWidth(image), h=CGImageGetHeight(image);
    require(w>0 && h>0 && w<=8192 && h<=8192,@"Overlay size");
    CGColorSpaceRef cs=CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx=CGBitmapContextCreate(nullptr,w,h,8,w*4,cs,kCGImageAlphaPremultipliedLast);
    require(ctx!=nullptr,@"Missing image context");
    CGContextSetBlendMode(ctx,kCGBlendModeCopy);
    CGContextDrawImage(ctx,CGRectMake(0,0,w,h),image);
    auto d=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:w height:h mipmapped:NO];
    id<MTLTexture> t=[gpu newTextureWithDescriptor:d];
    require(t!=nil,@"Overlay texture allocation failed");
    [t replaceRegion:MTLRegionMake2D(0,0,w,h) mipmapLevel:0 withBytes:CGBitmapContextGetData(ctx) bytesPerRow:4*w];
    CGContextRelease(ctx); CGColorSpaceRelease(cs); CGImageRelease(image); CFRelease(src);
    return t;
}
static id plane(CVPixelBufferRef pixel,int index,bool output){
    CVMetalTextureRef tex=nullptr;
    auto status=CVMetalTextureCacheCreateTextureFromImage(nullptr,cache,pixel,(__bridge CFDictionaryRef)@{(id)kCVMetalTextureUsage:@(output?MTLTextureUsageShaderWrite:MTLTextureUsageShaderRead)},
        index?MTLPixelFormatRG8Unorm:MTLPixelFormatR8Unorm,CVPixelBufferGetWidthOfPlane(pixel,index),CVPixelBufferGetHeightOfPlane(pixel,index),index,&tex);
    require(!status && tex,@"Cannot map pixel buffer");
    return CFBridgingRelease(tex);
}
static NSDictionary *nextPlate(){
    char *line=nullptr;size_t cap=0;
    ssize_t n=getline(&line,&cap,stdin);
    require(n>0 && n<65536,@"Incomplete page stream");
    NSData *d=[NSData dataWithBytesNoCopy:line length:n freeWhenDone:YES];
    return [NSJSONSerialization JSONObjectWithData:d options:0 error:nullptr];
}
// Keep only a handful of PNGs ahead of the encoder. The pipe is ordered,
// decoding is parallel and each slot is recycled only after its consumer reads it.
struct PageSlot {
    dispatch_semaphore_t ready=dispatch_semaphore_create(0);
    NSDictionary *info=nil;
    id<MTLTexture> pixels=nil;
};
struct Stream {
    PageSlot slots[6];
    dispatch_semaphore_t room;
    unsigned index=0;
    int capacity;
    explicit Stream(int width,int height):capacity(width*height>3000000?2:6) {
        room=dispatch_semaphore_create(capacity);
    }
};
static auto preparePages(int total,int w,int h) {
    auto stream=std::make_shared<Stream>(w,h);
    dispatch_async(dispatch_queue_create("promptcut.pages",DISPATCH_QUEUE_SERIAL),^{
        NSOperationQueue *images=[NSOperationQueue new];
        images.qualityOfService=NSQualityOfServiceUserInitiated; images.maxConcurrentOperationCount=2;
        int end=0;
        for(unsigned n=0;end<total;n++) @autoreleasepool {
            dispatch_semaphore_wait(stream->room,DISPATCH_TIME_FOREVER);
            PageSlot *slot=&stream->slots[n%stream->capacity];
            NSDictionary *info=nextPlate();
            require([info[@"a"] intValue]==end && [info[@"b"] intValue]>end && [info[@"b"] intValue]<=total,@"Invalid page");
            end=[info[@"b"] intValue];
            [images addOperationWithBlock:^{ @autoreleasepool {
                slot->info=info;
                slot->pixels=texture(info);
                dispatch_semaphore_signal(slot->ready);
            }}];
        }
        [images waitUntilAllOperationsAreFinished];
    });
    return stream;
}
int main(int argc,char **argv) { @autoreleasepool {
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED,0);
    require(argc==3,@"Expected manifest and output");
    NSError *err=nil;
    NSDictionary *m=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:@(argv[1])] options:0 error:&err];
    require(m!=nil,@"Invalid manifest",err);
    int w=[m[@"w"] intValue],h=[m[@"h"] intValue],num=[m[@"num"] intValue],den=[m[@"den"] intValue],total=[m[@"frames"] intValue];
    require(w>=16 && h>=16 && w<=4096 && h<=4096 && !(w%2) && !(h%2) && num>0 && den>0 && total>0,@"Invalid format");
    gpu=MTLCreateSystemDefaultDevice();
    require(gpu && !CVMetalTextureCacheCreate(nullptr,nullptr,gpu,nullptr,&cache),@"Metal unavailable");
    id<MTLLibrary> library=[gpu newLibraryWithSource:@(shader) options:nil error:&err];
    require(library!=nil,@"Metal compile",err);
    id<MTLComputePipelineState> pipe=[gpu newComputePipelineStateWithFunction:[library newFunctionWithName:@"paint"] error:&err];
    require(pipe!=nil,@"Metal pipeline",err);
    id<MTLCommandQueue> queue=[gpu newCommandQueue];
    AVURLAsset *asset=[AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:m[@"file"]] options:@{AVURLAssetPreferPreciseDurationAndTimingKey:@YES}];
    AVAssetTrack *track=[asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
    require(track && CGAffineTransformIsIdentity(track.preferredTransform) && track.naturalSize.width==w && track.naturalSize.height==h,@"Unsupported orientation or dimensions");
    AVAssetReader *reader=[AVAssetReader assetReaderWithAsset:asset error:&err];
    require(reader!=nil,@"Cannot open media",err);
    // Start the second decoder a little early. Never use a later frame in place
    // of the predecessor we need at the split (e.g. sparse variable-rate footage).
    double first=[m[@"clips"][0][@"want"] doubleValue];
    bool seeking=[m[@"seek"] boolValue] && first>1;
    if(seeking) reader.timeRange=CMTimeRangeMake(CMTimeMakeWithSeconds(first-1,1000000),kCMTimePositiveInfinity);
    bool full=[m[@"full"] boolValue];
    auto pixelFormat=full?kCVPixelFormatType_420YpCbCr8BiPlanarFullRange:kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    NSDictionary *surface=@{(id)kCVPixelBufferMetalCompatibilityKey:@YES,(id)kCVPixelBufferIOSurfacePropertiesKey:@{}};
    NSMutableDictionary *input=[surface mutableCopy];
    input[(id)kCVPixelBufferPixelFormatTypeKey]=@(pixelFormat);
    AVAssetReaderTrackOutput *read=[AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:input];
    read.alwaysCopiesSampleData=NO;
    [reader addOutput:read];
    require([reader startReading],@"Cannot decode",reader.error);
    AVAssetWriter *writer=[AVAssetWriter assetWriterWithURL:[NSURL fileURLWithPath:@(argv[2])] fileType:AVFileTypeMPEG4 error:&err];
    require(writer!=nil,@"Cannot open output",err);
    NSDictionary *video=@{AVVideoCodecKey:AVVideoCodecTypeH264,AVVideoWidthKey:@(w),AVVideoHeightKey:@(h),
        AVVideoEncoderSpecificationKey:@{(id)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:@YES},
        AVVideoColorPropertiesKey:@{AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2},
        AVVideoCompressionPropertiesKey:@{AVVideoQualityKey:m[@"quality"],AVVideoMaxKeyFrameIntervalKey:m[@"gop"],AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel,AVVideoExpectedSourceFrameRateKey:@((double)num/den)}};
    AVAssetWriterInput *sink=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:video];
    sink.mediaTimeScale=num;
    [writer addInput:sink];
    NSMutableDictionary *output=[surface mutableCopy];
    output[(id)kCVPixelBufferWidthKey]=@(w);output[(id)kCVPixelBufferHeightKey]=@(h);
    output[(id)kCVPixelBufferPixelFormatTypeKey]=@(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
    AVAssetWriterInputPixelBufferAdaptor *adapter=[AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:sink sourcePixelBufferAttributes:output];
    require([writer startWriting],@"Encoder start",writer.error);
    [writer startSessionAtSourceTime:kCMTimeZero];
    require(adapter.pixelBufferPool,@"Output pool unavailable");
    dispatch_queue_t encode=dispatch_queue_create("promptcut.encode",dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,QOS_CLASS_USER_INITIATED,0));
    dispatch_semaphore_t slots=dispatch_semaphore_create(8);
    NSArray *clips=m[@"clips"],*captions=m[@"captions"];
    NSUInteger ci=0,ti=0;
    CMSampleBufferRef current=nullptr,next=[read copyNextSampleBuffer];
    if(seeking) require(next && CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(next))<=first,@"Missing pre-roll");
    NSDictionary *clip=nil,*plate=nil,*title=nil;
    id<MTLTexture> empty=texture(nil),page=empty,sub=empty,grade=nil;
    MTLTextureDescriptor *dummy=[MTLTextureDescriptor new]; dummy.textureType=MTLTextureType3D; dummy.pixelFormat=MTLPixelFormatRGBA32Float;
    id<MTLTexture> identity=[gpu newTextureWithDescriptor:dummy];
    auto pages=preparePages(total,w,h);
    double prev=-1;
    for(int f=0;f<total;f++) @autoreleasepool {
        if(!clip || f>=[clip[@"b"] intValue]){
            require(ci<clips.count,@"No clip");
            clip=clips[ci++];
            require([clip[@"a"] intValue]==f && [clip[@"b"] intValue]>f,@"Invalid clip bounds");
            grade=clip[@"grade"]?texture(clip[@"grade"]):identity;
        }
        if(!plate || f>=[plate[@"b"] intValue]){
            PageSlot &slot=pages->slots[pages->index++%pages->capacity];
            // Pages may still be drawing (a first export streams them): allow three 30 s capture tries and the read.
            require(!dispatch_semaphore_wait(slot.ready,dispatch_time(DISPATCH_TIME_NOW,150*NSEC_PER_SEC)),@"Overlay generation stalled");
            plate=slot.info;
            page=slot.pixels;
            slot.info=nil; slot.pixels=nil;
            dispatch_semaphore_signal(pages->room);
            require([plate[@"a"] intValue]==f && [plate[@"b"] intValue]>f,@"Invalid overlay bounds");

        }
        if(title && f>=[title[@"b"] intValue]){title=nil;sub=empty;}
        if(ti<captions.count && f==[captions[ti][@"a"] intValue]){
            title=captions[ti++]; sub=texture(title);
        }
        double want=[clip[@"want"] doubleValue]+(f-[clip[@"a"] intValue])*(double)den/num;
        require(want>=prev,@"Non-linear decode"); prev=want;
        int64_t us=floor((want+.001)*1e6+.001);
        while(next && (!current || llround(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(next))*1e6)<=us)){
            if(current)CFRelease(current);
            current=next;next=[read copyNextSampleBuffer];
        }
        require(current && reader.status!=AVAssetReaderStatusFailed,@"Source read failed",reader.error);
        CVPixelBufferRef src=CMSampleBufferGetImageBuffer(current);
        require(src && CVPixelBufferGetPixelFormatType(src)==pixelFormat && CVPixelBufferGetWidth(src)==w && CVPixelBufferGetHeight(src)==h,@"Source changed format");
        require(dispatch_semaphore_wait(slots,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC))==0,@"Encoder stalled");
        CVPixelBufferRef dst=nullptr;
        require(CVPixelBufferPoolCreatePixelBuffer(nullptr,adapter.pixelBufferPool,&dst)==kCVReturnSuccess,@"Output allocation");
        NSArray *tex=@[plane(src,0,false),plane(src,1,false),plane(dst,0,true),plane(dst,1,true)];
        id<MTLCommandBuffer> job=[queue commandBuffer];
        id<MTLComputeCommandEncoder> pass=[job computeCommandEncoder];
        [pass setComputePipelineState:pipe];
        for(int k=0;k<4;k++) [pass setTexture:CVMetalTextureGetTexture((__bridge CVMetalTextureRef)tex[k]) atIndex:k];
        [pass setTexture:grade atIndex:4];[pass setTexture:page atIndex:5];[pass setTexture:sub atIndex:6];
        Settings s={[clip[@"x"] floatValue],[clip[@"y"] floatValue],[clip[@"scale"] floatValue],[clip[@"flip"] floatValue],
          [plate[@"x"] intValue],[plate[@"y"] intValue],[title[@"x"] intValue],[title[@"y"] intValue],grade!=identity,full};
        [pass setBytes:&s length:sizeof(s) atIndex:0];
        [pass dispatchThreads:MTLSizeMake(w/2,h/2,1) threadsPerThreadgroup:MTLSizeMake(16,8,1)];
        [pass endEncoding];
        CVPixelBufferRetain(src);
        [job commit];
        dispatch_async(encode,^{ @autoreleasepool {
            [job waitUntilCompleted];
            require(job.status==MTLCommandBufferStatusCompleted && tex.count==4,@"Metal execution",job.error);
            CVPixelBufferRelease(src);
            int tries=0;
            while(!sink.readyForMoreMediaData){
                require(writer.status==AVAssetWriterStatusWriting && tries++<15000,@"Video writer stalled",writer.error);
                usleep(500);
            }
            require([adapter appendPixelBuffer:dst withPresentationTime:CMTimeMake((int64_t)f*den,num)],@"Encoder rejected frame",writer.error);
            CVPixelBufferRelease(dst);
            if((f+1)%120==0 || f+1==total){printf("%d\n",f+1);fflush(stdout);}
            dispatch_semaphore_signal(slots);
        }});
    }
    dispatch_sync(encode,^{});
    if(current)CFRelease(current);if(next)CFRelease(next);
    [reader cancelReading];
    [writer endSessionAtSourceTime:CMTimeMake((int64_t)total*den,num)];
    [sink markAsFinished];
    dispatch_semaphore_t finished=dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(finished);}];
    dispatch_semaphore_wait(finished,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC));
    require(writer.status==AVAssetWriterStatusCompleted,@"Encoder finish",writer.error);
    CFRelease(cache);
    return 0;
}}
