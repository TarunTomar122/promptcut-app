// The film's main track read straight from its files, fitted, graded and laid under the pages' pictures on the chip.
// Each clip names its file and where its picture lands on the stage; a file is read forward and opened again only
// where a clip starts earlier or far ahead. All media times in the manifest refer to the presentation timeline.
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
// Scalars only, in the order of the host's structs: the two lay out alike.
struct Layer {
    float rx,ry,rw,rh;          // where the whole picture lands on the stage, in output pixels
    float bx0,by0,bx1,by1;      // the clip's box: nothing of it is drawn outside
    float m0,m1,m2,m3,m4,m5;    // picture (0-1, as shown) to file (0-1, as stored): a phone's rotation
    float norm,yoff,yscale,coff,cscale,kr,kb; // the file's numbers to Y'CbCr, and its matrix
    float flip,alpha;           // mirrored (-1), and how much of what is under it it hides
    int grade,look,tx,ty;
};
// The clips on at a frame, the lowest first: each is drawn over the ones before it.
struct Settings {
    Layer l[16];
    float gr,gg,gb;             // the stage's ground
    int px,py,cx,cy,count;
    int ox,oy,ux,uy;            // where the pages over the captions, and the ones under the footage, are laid
};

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
kernel void paint(texture2d<float,access::write> yout [[texture(2)]], texture2d<float,access::write> uvout [[texture(3)]],
                  texture2d<float,access::read> page [[texture(5)]], texture2d<float,access::read> sub [[texture(6)]],
                  array<texture2d<float>,16> luma [[texture(8)]], array<texture2d<float>,16> chroma [[texture(24)]],
                  array<texture3d<float,access::read>,16> table [[texture(40)]], array<texture3d<float,access::read>,16> shown [[texture(56)]],
                  texture2d<float,access::read> above [[texture(72)]], texture2d<float,access::read> below [[texture(73)]],
                  constant Settings &s [[buffer(0)]], uint2 group [[thread_position_in_grid]]) {
    constexpr sampler linear(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 sum = 0;
    for(uint y=0;y<2;y++) for(uint x=0;x<2;x++){
        uint2 xy=group*2+uint2(x,y);
        float2 at=float2(xy)+0.5;
        // From the bottom: the ground, the pages under the footage, the clips, the pages, the captions, the pages over them.
        float4 under=below.read(xy-uint2(s.ux,s.uy));
        float3 color = float3(s.gr,s.gg,s.gb)*(1-under.a)+under.rgb;
        for(int k=0;k<s.count;k++){
            Layer l=s.l[k];
            float2 p=(at-float2(l.rx,l.ry))/float2(l.rw,l.rh);
            if(!(at.x>l.bx0 && at.y>l.by0 && at.x<l.bx1 && at.y<l.by1 && p.x>0 && p.y>0 && p.x<1 && p.y<1)) continue;
            if(l.flip<0)p.x=1-p.x;
            float kg = 1-l.kr-l.kb;
            // A picture made smaller is averaged over the pixels each output pixel covers. Each tap is colored
            // (matrix, grade, the browser's look) before the mean is taken, as a graded copy scaled by the browser
            // is: with a table a tap is one source pixel, without one two (one tap at half size is the mean of four).
            float3 mean=0;
            for(int j=0;j<l.ty;j++) for(int i=0;i<l.tx;i++){
                float2 t=p+((float2(i,j)+0.5)/float2(l.tx,l.ty)-0.5)/float2(l.rw,l.rh);
                float2 q=float2(l.m0*t.x+l.m1*t.y+l.m2,l.m3*t.x+l.m4*t.y+l.m5);
                float v=(luma[k].sample(linear,q).x*l.norm-l.yoff)*l.yscale;
                float2 c=(chroma[k].sample(linear,q).rg*l.norm-l.coff)*l.cscale;
                float r=v+2*(1-l.kr)*c.y, b=v+2*(1-l.kb)*c.x;
                float3 one=saturate(float3(r,(v-l.kr*r-l.kb*b)/kg,b));
                if(l.grade) one=saturate(applyGrade(table[k],one));
                if(l.look) one=saturate(applyGrade(shown[k],one));
                mean+=one;
            }
            color=mix(color,mean/float(l.tx*l.ty),l.alpha);
        }
        float4 over=page.read(xy-uint2(s.px,s.py)), title=sub.read(xy-uint2(s.cx,s.cy)), last=above.read(xy-uint2(s.ox,s.oy));
        color=color*(1-over.a)+over.rgb;
        color=color*(1-title.a)+title.rgb;
        color=saturate(color*(1-last.a)+last.rgb);
        float Y=dot(color,float3(.2126,.7152,.0722));
        yout.write(float4((16+219*Y)/255),xy);
        sum+=float2(color.b-Y,color.r-Y);
    }
    uvout.write(float4((128+sum*(56.0/float2(1.8556,1.5748)))/255,0,0),group);
}
)MSL";

// The most clips drawn at one frame (the shader's lists are this long: a wall of small pictures over a background).
const int MOST=16;
// The most of a picture's pixels a side that are averaged into one (the planner's SMALLEST): a tap is one pixel
// under a table, so that each is colored before the mean is taken, and two without.
const int TAPS=32;
struct Layer {
    float rx,ry,rw,rh, bx0,by0,bx1,by1, m0,m1,m2,m3,m4,m5, norm,yoff,yscale,coff,cscale,kr,kb, flip,alpha;
    int grade,look,tx,ty;
};
struct Settings {
    Layer l[MOST];
    float gr,gg,gb;
    int px,py,cx,cy,count;
    int ox,oy,ux,uy;
};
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
static id plane(CVPixelBufferRef pixel,int index,bool output,bool wide=false){
    CVMetalTextureRef tex=nullptr;
    auto format=index?(wide?MTLPixelFormatRG16Unorm:MTLPixelFormatRG8Unorm):(wide?MTLPixelFormatR16Unorm:MTLPixelFormatR8Unorm);
    auto status=CVMetalTextureCacheCreateTextureFromImage(nullptr,cache,pixel,(__bridge CFDictionaryRef)@{(id)kCVMetalTextureUsage:@(output?MTLTextureUsageShaderWrite:MTLTextureUsageShaderRead)},
        format,CVPixelBufferGetWidthOfPlane(pixel,index),CVPixelBufferGetHeightOfPlane(pixel,index),index,&tex);
    require(!status && tex,@"Cannot map pixel buffer");
    return CFBridgingRelease(tex);
}
// One file being read forward. `current` is the frame shown at the last time asked, `next` the one after it.
struct Source {
    NSString *file=nil;
    AVAssetReader *reader=nil;
    AVAssetReaderTrackOutput *read=nil;
    CMSampleBufferRef current=nullptr,next=nullptr;
    OSType format=0;
    bool wide=false;
    float m[6]={1,0,0,0,1,0};
    double shownW=0,shownH=0,asked=-1;
    void close(){
        if(current)CFRelease(current);
        if(next)CFRelease(next);
        current=next=nullptr;
        [reader cancelReading];
        reader=nil;read=nil;file=nil;asked=-1;
    }
};
static OSType formatOf(bool full,bool wide){
    return wide?(full?kCVPixelFormatType_420YpCbCr10BiPlanarFullRange:kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange)
               :(full?kCVPixelFormatType_420YpCbCr8BiPlanarFullRange:kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
}
static NSMutableDictionary<NSString*,AVURLAsset*> *assets;
// Open `file` so that the frame shown at `want` is the first kept: read from a little before it, since the frame
// shown may start well before `want` (sparse variable-rate footage), and from further back when that was not enough.
static void openSource(Source &src,NSString *file,double want,bool full,bool wide){
    src.close();
    AVURLAsset *asset=assets[file];
    if(!asset) asset=assets[file]=[AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:file] options:@{AVURLAssetPreferPreciseDurationAndTimingKey:@YES}];
    AVAssetTrack *track=[asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
    require(track!=nil,@"No picture in file");
    // The file's pixels are stored unturned; a phone's video says how it is shown. Whole quarter turns and mirrors.
    CGAffineTransform t=track.preferredTransform;
    require((fabs(t.a)<1e-3 && fabs(t.d)<1e-3 && fabs(fabs(t.b)-1)<1e-3 && fabs(fabs(t.c)-1)<1e-3) ||
            (fabs(t.b)<1e-3 && fabs(t.c)<1e-3 && fabs(fabs(t.a)-1)<1e-3 && fabs(fabs(t.d)-1)<1e-3),@"Unsupported orientation");
    CGSize stored=track.naturalSize;
    CGRect shown=CGRectApplyAffineTransform(CGRectMake(0,0,stored.width,stored.height),t);
    // shown (0-1) -> shown pixels -> stored pixels -> stored (0-1)
    CGAffineTransform back=CGAffineTransformInvert(CGAffineTransformConcat(t,CGAffineTransformMakeTranslation(-shown.origin.x,-shown.origin.y)));
    src.m[0]=back.a*shown.size.width/stored.width;  src.m[1]=back.c*shown.size.height/stored.width;  src.m[2]=back.tx/stored.width;
    src.m[3]=back.b*shown.size.width/stored.height; src.m[4]=back.d*shown.size.height/stored.height; src.m[5]=back.ty/stored.height;
    src.shownW=shown.size.width; src.shownH=shown.size.height;
    src.wide=wide;
    src.format=formatOf(full,wide);
    NSDictionary *input=@{(id)kCVPixelBufferMetalCompatibilityKey:@YES,(id)kCVPixelBufferIOSurfacePropertiesKey:@{},(id)kCVPixelBufferPixelFormatTypeKey:@(src.format)};
    double begins=0;
    for(AVAssetTrackSegment *part in track.segments){
        if(!part.empty) break;
        begins=CMTimeGetSeconds(CMTimeRangeGetEnd(part.timeMapping.target));
    }
    static const double back_by[]={1,4,16,-1};
    for(double lead:back_by){
        NSError *err=nil;
        AVAssetReader *reader=[AVAssetReader assetReaderWithAsset:asset error:&err];
        require(reader!=nil,@"Cannot open media",err);
        double start=lead<0?0:want-lead;
        if(start>0) reader.timeRange=CMTimeRangeMake(CMTimeMakeWithSeconds(start,1000000),kCMTimePositiveInfinity);
        AVAssetReaderTrackOutput *read=[AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:input];
        read.alwaysCopiesSampleData=NO;
        [reader addOutput:read];
        require([reader startReading],@"Cannot decode",reader.error);
        CMSampleBufferRef first=[read copyNextSampleBuffer];
        // A picture that starts after its file does (sound from 0, the first frame a few hundredths later) is
        // handed out with a black frame for the wait: the first real frame is shown from the start instead.
        while(first && CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(first))<begins-1e-6){
            CFRelease(first);
            first=[read copyNextSampleBuffer];
        }
        // Never use a later frame in place of the one shown at `want`.
        if(start>0 && !(first && CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(first))<=fmax(want,begins))){
            if(first)CFRelease(first);
            [reader cancelReading];
            continue;
        }
        src.file=file;src.reader=reader;src.read=read;src.next=first;
        return;
    }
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
    id<MTLTexture> pixels=nil,top=nil,under=nil;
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
        // The pages over the captions and the ones under the footage, where the film has them, often stand (a
        // vignette over the whole film) while the pages between change every frame: a picture still the one of
        // the row before is not read again. Read here, in order, when it is another.
        NSString *topFile=nil,*underFile=nil;
        id<MTLTexture> top=nil,under=nil;
        for(unsigned n=0;end<total;n++) @autoreleasepool {
            dispatch_semaphore_wait(stream->room,DISPATCH_TIME_FOREVER);
            PageSlot *slot=&stream->slots[n%stream->capacity];
            NSDictionary *info=nextPlate();
            require([info[@"a"] intValue]==end && [info[@"b"] intValue]>end && [info[@"b"] intValue]<=total,@"Invalid page");
            end=[info[@"b"] intValue];
            NSDictionary *over=info[@"top"],*below=info[@"under"];
            if(!over){ top=nil; topFile=nil; } else if(![over[@"file"] isEqual:topFile]){ top=texture(over); topFile=over[@"file"]; }
            if(!below){ under=nil; underFile=nil; } else if(![below[@"file"] isEqual:underFile]){ under=texture(below); underFile=below[@"file"]; }
            id<MTLTexture> topNow=top,underNow=under;
            [images addOperationWithBlock:^{ @autoreleasepool {
                slot->info=info;
                slot->pixels=texture(info);
                slot->top=topNow;
                slot->under=underNow;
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
    assets=[NSMutableDictionary new];
    AVAssetWriter *writer=[AVAssetWriter assetWriterWithURL:[NSURL fileURLWithPath:@(argv[2])] fileType:AVFileTypeMPEG4 error:&err];
    require(writer!=nil,@"Cannot open output",err);
    NSDictionary *video=@{AVVideoCodecKey:AVVideoCodecTypeH264,AVVideoWidthKey:@(w),AVVideoHeightKey:@(h),
        AVVideoEncoderSpecificationKey:@{(id)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:@YES},
        AVVideoColorPropertiesKey:@{AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2},
        AVVideoCompressionPropertiesKey:@{AVVideoQualityKey:m[@"quality"],AVVideoMaxKeyFrameIntervalKey:m[@"gop"],AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel,AVVideoExpectedSourceFrameRateKey:@((double)num/den)}};
    AVAssetWriterInput *sink=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:video];
    sink.mediaTimeScale=num;
    [writer addInput:sink];
    NSDictionary *output=@{(id)kCVPixelBufferMetalCompatibilityKey:@YES,(id)kCVPixelBufferIOSurfacePropertiesKey:@{},
        (id)kCVPixelBufferWidthKey:@(w),(id)kCVPixelBufferHeightKey:@(h),
        (id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)};
    AVAssetWriterInputPixelBufferAdaptor *adapter=[AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:sink sourcePixelBufferAttributes:output];
    require([writer startWriting],@"Encoder start",writer.error);
    [writer startSessionAtSourceTime:kCMTimeZero];
    require(adapter.pixelBufferPool,@"Output pool unavailable");
    dispatch_queue_t encode=dispatch_queue_create("promptcut.encode",dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,QOS_CLASS_USER_INITIATED,0));
    dispatch_semaphore_t slots=dispatch_semaphore_create(8);
    NSArray *clips=m[@"clips"],*captions=m[@"captions"],*groundOf=m[@"ground"];
    NSUInteger ci=0,ti=0;
    Source srcs[MOST];
    int count=0,rowAt=0;
    NSArray *layers=@[];
    NSDictionary *clip=nil,*plate=nil,*title=nil;
    id<MTLTexture> empty=texture(nil),page=empty,sub=empty,above=empty,below=empty,grade[MOST],look[MOST];
    MTLTextureDescriptor *dummy=[MTLTextureDescriptor new]; dummy.textureType=MTLTextureType3D; dummy.pixelFormat=MTLPixelFormatRGBA32Float;
    id<MTLTexture> identity=[gpu newTextureWithDescriptor:dummy];
    // What a clip that shows nothing (a gap on the track) reads in place of a file's planes.
    id<MTLTexture> blank=[gpu newTextureWithDescriptor:[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRG8Unorm width:1 height:1 mipmapped:NO]];
    NSMutableDictionary<NSString*,id<MTLTexture>> *tables=[NSMutableDictionary new];
    auto tableOf=^id<MTLTexture>(NSDictionary *item){
        if(!item || item==(id)NSNull.null) return identity;
        id<MTLTexture> t=tables[item[@"file"]];
        // A film of many grades is not all kept on the chip: the few in use are, the rest are read again.
        // A wall of clips each with a grade and a look of its own is kept whole (a row holds its own in any case).
        if(!t){ if(tables.count>=2*MOST)[tables removeAllObjects]; t=tables[item[@"file"]]=texture(item); }
        return t;
    };
    auto pages=preparePages(total,w,h);
    Settings base={};
    base.gr=groundOf.count==3?[groundOf[0] floatValue]:0; base.gg=groundOf.count==3?[groundOf[1] floatValue]:0; base.gb=groundOf.count==3?[groundOf[2] floatValue]:0;
    Settings fit=base;
    for(int f=0;f<total;f++) @autoreleasepool {
        if(!clip || f>=[clip[@"b"] intValue]){
            require(ci<clips.count,@"No clip");
            clip=clips[ci++];
            require([clip[@"a"] intValue]==f && [clip[@"b"] intValue]>f,@"Invalid clip bounds");
            rowAt=f;
            layers=clip[@"layers"];
            if(!layers || layers==(id)NSNull.null) layers=@[];
            count=(int)layers.count;
            require(count<=MOST,@"Too many clips at once");
            // A file this row goes on with, a little ahead of where it was read to: read on. Another file, an
            // earlier moment or one far ahead: opened there. Files no longer shown are let go.
            Source on[MOST];
            for(int i=0;i<count;i++){
                NSString *file=layers[i][@"file"];
                double first=[layers[i][@"want"] doubleValue];
                // Of several readers of one file (it is on twice at once), the one nearest behind: each clip keeps its own.
                int best=-1;
                for(int j=0;j<MOST;j++) if(srcs[j].reader && [srcs[j].file isEqualToString:file] && first>=srcs[j].asked && first-srcs[j].asked<=1.5 && (best<0 || srcs[j].asked>srcs[best].asked)) best=j;
                if(best>=0) std::swap(on[i],srcs[best]);
            }
            for(int j=0;j<MOST;j++){ srcs[j].close(); std::swap(srcs[j],on[j]); }
            fit=base; fit.count=count;
            for(int i=0;i<count;i++){
                NSDictionary *one=layers[i];
                Source &src=srcs[i];
                Layer &l=fit.l[i];
                bool full=[one[@"full"] boolValue],wide=[one[@"depth"] intValue]==10;
                if(!src.reader) openSource(src,one[@"file"],[one[@"want"] doubleValue],full,wide);
                require(src.reader!=nil,@"Missing pre-roll");
                require(src.wide==wide && src.format==formatOf(full,wide),@"One file read two ways");
                grade[i]=tableOf(one[@"grade"]); look[i]=tableOf(one[@"look"]);
                NSArray *rect=one[@"rect"],*box=one[@"box"];
                require(rect.count==4 && [rect[2] doubleValue]>0 && [rect[3] doubleValue]>0,@"Invalid clip rectangle");
                l.rx=[rect[0] floatValue];l.ry=[rect[1] floatValue];l.rw=[rect[2] floatValue];l.rh=[rect[3] floatValue];
                l.bx0=box.count==4?[box[0] floatValue]:0; l.by0=box.count==4?[box[1] floatValue]:0;
                l.bx1=box.count==4?l.bx0+[box[2] floatValue]:w; l.by1=box.count==4?l.by0+[box[3] floatValue]:h;
                memcpy(&l.m0,src.m,sizeof(src.m));
                l.flip=[one[@"flip"] floatValue]<0?-1:1;
                l.alpha=one[@"alpha"]?fmin(1,fmax(0,[one[@"alpha"] floatValue])):1;
                // Y'CbCr as the file stores it: 10 bits sit at the top of 16, video range has its foot and head room.
                double top=wide?1023:255,unit=wide?4:1;
                l.norm=wide?65535.0/65472.0:1;
                l.yoff=full?0:16*unit/top; l.yscale=full?1:top/(219*unit);
                l.coff=128*unit/top; l.cscale=full?1:top/(224*unit);
                NSString *matrix=one[@"matrix"];
                bool sd=[matrix isEqual:@"smpte170m"]||[matrix isEqual:@"bt470bg"],wideGamut=[matrix isEqual:@"bt2020nc"];
                l.kr=sd?0.299:wideGamut?0.2627:0.2126; l.kb=sd?0.114:wideGamut?0.0593:0.0722;
                l.grade=grade[i]!=identity; l.look=look[i]!=identity;
                // Source pixels an output pixel covers: one to a tap under a table, two without.
                double each=l.grade||l.look?1:2;
                l.tx=(int)fmin(TAPS,fmax(1,ceil(src.shownW/l.rw/each-1e-3)));
                l.ty=(int)fmin(TAPS,fmax(1,ceil(src.shownH/l.rh/each-1e-3)));
            }
        }
        if(!plate || f>=[plate[@"b"] intValue]){
            PageSlot &slot=pages->slots[pages->index++%pages->capacity];
            // Pages may still be drawing (a first export streams them): allow three 30 s capture tries and the read.
            require(!dispatch_semaphore_wait(slot.ready,dispatch_time(DISPATCH_TIME_NOW,150*NSEC_PER_SEC)),@"Overlay generation stalled");
            plate=slot.info;
            page=slot.pixels; above=slot.top?:empty; below=slot.under?:empty;
            slot.info=nil; slot.pixels=nil; slot.top=nil; slot.under=nil;
            dispatch_semaphore_signal(pages->room);
            require([plate[@"a"] intValue]==f && [plate[@"b"] intValue]>f,@"Invalid overlay bounds");

        }
        if(title && f>=[title[@"b"] intValue]){title=nil;sub=empty;}
        if(ti<captions.count && f==[captions[ti][@"a"] intValue]){
            title=captions[ti++]; sub=texture(title);
        }
        // Each clip's frame shown now, kept (with its surfaces' wrappers) until the chip has drawn it.
        NSMutableArray *held=[NSMutableArray new];
        id<MTLTexture> lumas[MOST],chromas[MOST];
        for(int i=0;i<count;i++){
            NSDictionary *one=layers[i];
            Source &src=srcs[i];
            // A clip played faster or slower goes that much further into its file each frame.
            double want=[one[@"want"] doubleValue]+(f-rowAt)*(double)den/num*(one[@"speed"]?[one[@"speed"] doubleValue]:1);
            require(want>=src.asked,@"Non-linear decode"); src.asked=want;
            int64_t us=floor((want+.001)*1e6+.001);
            while(src.next && (!src.current || llround(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(src.next))*1e6)<=us)){
                if(src.current)CFRelease(src.current);
                src.current=src.next;src.next=[src.read copyNextSampleBuffer];
            }
            require(src.current && src.reader.status!=AVAssetReaderStatusFailed,@"Source read failed",src.reader.error);
            CVPixelBufferRef from=CMSampleBufferGetImageBuffer(src.current);
            require(from && CVPixelBufferGetPixelFormatType(from)==src.format,@"Source changed format");
            // The picture the plan was made for: a frame of another size (a file that changes size, edges kept
            // by the decoder) is not fitted by these numbers.
            NSArray *size=one[@"size"];
            require(size.count!=2 || ((int)CVPixelBufferGetWidth(from)==[size[0] intValue] && (int)CVPixelBufferGetHeight(from)==[size[1] intValue]),@"Source frame size");
            id y=plane(from,0,false,src.wide),c=plane(from,1,false,src.wide);
            [held addObjectsFromArray:@[(__bridge id)from,y,c]];
            lumas[i]=CVMetalTextureGetTexture((__bridge CVMetalTextureRef)y); chromas[i]=CVMetalTextureGetTexture((__bridge CVMetalTextureRef)c);
        }
        require(dispatch_semaphore_wait(slots,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC))==0,@"Encoder stalled");
        CVPixelBufferRef dst=nullptr;
        require(CVPixelBufferPoolCreatePixelBuffer(nullptr,adapter.pixelBufferPool,&dst)==kCVReturnSuccess,@"Output allocation");
        id outY=plane(dst,0,true),outC=plane(dst,1,true);
        [held addObjectsFromArray:@[outY,outC]];
        id<MTLCommandBuffer> job=[queue commandBuffer];
        id<MTLComputeCommandEncoder> pass=[job computeCommandEncoder];
        [pass setComputePipelineState:pipe];
        [pass setTexture:CVMetalTextureGetTexture((__bridge CVMetalTextureRef)outY) atIndex:2];
        [pass setTexture:CVMetalTextureGetTexture((__bridge CVMetalTextureRef)outC) atIndex:3];
        // Every place of the shader's lists is filled: a clip's planes and tables, or ones that are never read.
        for(int i=0;i<MOST;i++){
            [pass setTexture:i<count?lumas[i]:blank atIndex:8+i]; [pass setTexture:i<count?chromas[i]:blank atIndex:8+MOST+i];
            [pass setTexture:i<count?grade[i]:identity atIndex:8+2*MOST+i]; [pass setTexture:i<count?look[i]:identity atIndex:8+3*MOST+i];
        }
        [pass setTexture:page atIndex:5];[pass setTexture:sub atIndex:6];
        [pass setTexture:above atIndex:8+4*MOST];[pass setTexture:below atIndex:8+4*MOST+1];
        Settings s=fit;
        s.px=[plate[@"x"] intValue];s.py=[plate[@"y"] intValue];s.cx=[title[@"x"] intValue];s.cy=[title[@"y"] intValue];
        s.ox=[plate[@"top"][@"x"] intValue];s.oy=[plate[@"top"][@"y"] intValue];s.ux=[plate[@"under"][@"x"] intValue];s.uy=[plate[@"under"][@"y"] intValue];
        [pass setBytes:&s length:sizeof(s) atIndex:0];
        [pass dispatchThreads:MTLSizeMake(w/2,h/2,1) threadsPerThreadgroup:MTLSizeMake(16,8,1)];
        [pass endEncoding];
        [job commit];
        dispatch_async(encode,^{ @autoreleasepool {
            [job waitUntilCompleted];
            require(job.status==MTLCommandBufferStatusCompleted && held.count>=2,@"Metal execution",job.error);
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
    for(Source &src:srcs) src.close();
    [writer endSessionAtSourceTime:CMTimeMake((int64_t)total*den,num)];
    [sink markAsFinished];
    dispatch_semaphore_t finished=dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(finished);}];
    dispatch_semaphore_wait(finished,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC));
    require(writer.status==AVAssetWriterStatusCompleted,@"Encoder finish",writer.error);
    CFRelease(cache);
    return 0;
}}
