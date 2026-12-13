#pragma once
#include <memory>
#include <cmath>
#include <cstring>
#include <cstdlib>
// Normalized 3D tables only. The first triple carries the grid size. Red changes fastest, matching FFmpeg tetrahedral interpolation.
static const char *gradeSource=R"metal(
#include <metal_stdlib>
using namespace metal;
float3 gradePixel(device const packed_float3 *cube, float3 rgb) {
    int edge = int(cube[0].x);
    float3 v = saturate(rgb) * float(edge-1);
    int3 cell = min(int3(v), int3(edge-2));
    float3 f = v - float3(cell);
    int base = 1 + cell.x + edge * cell.y + edge*edge * cell.z;
    int3 stride = int3(1,edge,edge*edge);
    if (f.x < f.y) { f.xy = f.yx; stride.xy = stride.yx; }
    if (f.y < f.z) { f.yz = f.zy; stride.yz = stride.zy; }
    if (f.x < f.y) { f.xy = f.yx; stride.xy = stride.yx; }
    return saturate(float3(cube[base]) * (1.f-f.x)
         + float3(cube[base+stride.x]) * (f.x-f.y)
         + float3(cube[base+stride.x+stride.y]) * (f.y-f.z)
         + float3(cube[base+1+edge+edge*edge]) * f.z);
}
)metal";
static id<MTLBuffer> loadGrade(id<MTLDevice> device,const char *path){
    std::unique_ptr<FILE, decltype(&fclose)> file(fopen(path,"r"),fclose);
    FILE *fp=file.get();
    if (!fp) return nil;
    // The common 17, 33 and 65 point tables need no conversion. Reject
    // shapers, custom domains and extra data so FFmpeg can interpret them.
    char line[512];
    size_t expected=0;
    std::vector<float> values;
    while(fgets(line,sizeof line,fp)){
        if (!strchr(line,'\n') && !feof(fp)) return nil;
        char *p=line+strspn(line," \t\r\n");
        if (*p==0 || *p=='#') continue;
        if (!expected && !strncmp(p,"TITLE ",6)) continue;
        if (!expected) {
            if(strncmp(p,"LUT_3D_SIZE",11) || (p[11]!=' ' && p[11]!='\t')) return nil;
            char *end;
            long edge=strtol(p+11,&end,10);
            if((edge!=17 && edge!=33 && edge!=65) || end[strspn(end," \t\r\n")]) return nil;
            expected=3+edge*edge*edge*3;
            values.reserve(expected);
            values.insert(values.end(),{float(edge),0.f,0.f});
            continue;
        }
        if(values.size()>=expected) return nil;
        for(int k=0;k<3;k++){
            char *end;
            float x=strtof(p,&end);
            if(end==p || !std::isfinite(x) || std::abs(x)>65504.f) return nil;
            values.push_back(x);
            p=end;
        }
        if (p[strspn(p," \t\r\n")]!=0) return nil;
    }
    if (!expected || values.size()!=expected || ferror(fp)) return nil;
    return [device newBufferWithBytes:values.data() length:values.size()*sizeof(float) options:MTLResourceStorageModeShared];
}
