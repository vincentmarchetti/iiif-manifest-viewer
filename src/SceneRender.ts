import * as manifesto from "@kshell/manifesto-prezi4";
import {IManifestRender} from "./Manifest3DViewer.js";
import {Transform, 
        transformsToPlacements, 
        Rotation, 
        Translation, 
        Placement, 
        relativeRotation,
        relative_rotation_from_displacement,
        directionFromOrientation,
        directionFromDisplacement } from "@kshell/iiif-x3d-transforms";
        
import {Vector3} from "threejs-math";
//import {Actors} from "./Actors.ts";

import { x3d_init } from "./x3d_init.js";

import type X3D from "x_ite";

type WrappedInline = X3D.ConcreteNodeTypes["Transform"] | X3D.ConcreteNodeTypes["Inline"];
type ColorType = [number,number,number];


type CameraGeometry = {
    location : Vector3,
    center   : Vector3,
    orientation : Rotation
} 

/*
These definition do (and need to) match
the names for type of IIIF Camera resources
*/
const enum CameraType {
    Perspective = "PersectiveCamera",
    Orthographic = "OrthographicCamera"
}

/*
fieldOfView is not defined (in the Presentation 4 spec, as of 11 Dec 2026)
for orthographic cameras. For perspective cameras is a value in degrees,
0 < FieldOfView < 180
*/
type CameraProperties = {
    type : CameraType,
    fieldOfView : number
}

// Developer Note: Jan 13 2026, import of render_stub_content is strictly a 
// development feature, not relevant to production level
//import {render_stub_content} from "./render_stub_content.ts";
//import {expect} from "chai";


/*
Code in this module assumes there is an object this.manifest_render.x3dLib in the global context due
to having imported the X_ITE library. This will be sanity-checked in the
constructor for the SceneRender class
*/

/*
SceneHooks will be an instance with a number of elements
referring to HTMLElements inside the scene, or other constructs,
that can be used to client to connect to external UI elements
for the purpose of modifying the scene.

It will support the mechanism by which activating annotations are triggered
by HTML events.
*/
export interface SceneHooks {
    isHouseLightsOn? : boolean;  
};

type AxesValues = manifesto.AxesValues; // rem: an array of 4 numbers


function TransformsForBody( resource : manifesto.JSONLDResource):Transform[] {
    if ((resource as any).isSpecificResource ){
        /*
        Developer note Mar 23 2026
        Here is an unfortunate naming quirk. As inherites from the IIIF Presentation 4
        spec, the property on the manifesto.SpecificResource call Transform is 
        a list of IIIF Transform resources
        */
        const transformList :   manifesto.ITransform[] = (resource as unknown as manifesto.SpecificResource).Transform ?? 
                                ([] as manifesto.ITransform[]);
        try{
            return transformList.map( (t:manifesto.ITransform, index:number):Transform =>{
                try{
                    return Transform.from_manifesto_transform(t);
                }
                catch (error){
                    const msg=`Array.map index ${index} | ${error}`;
                    throw new Error(msg);
                }
            });
        }
        catch (error){
            const msg = `SceneRender.TransformsForBody | ${error}`;
            throw new Error(msg);
            // dev note 20260301: following is essentially "ignore bad input"
            // remove as cruft 1 April 2026
            console.error(msg); 
            return ( [] as Transform[] )
        }
    };
    return ( [] as Transform[] );
};

function TranslationForTarget( resource : manifesto.JSONLDResource):Translation {
    try{

    const selector = (( resource as any).isSpecificResource && 
                        (resource as manifesto.SpecificResource).Selector) ?? null;    
    return  (selector?.isPointSelector && Transform.from_point_selector(selector)) ?? Translation.Identity;
    }
    catch (error){
        const msg = `TranslationForTarget | ${error}`;
        throw new Error(msg);
    }
};

function thisOrSource(resource: manifesto.JSONLDResource):manifesto.ManifestResource{
    if ((resource as any).isSpecificResource ) 
        return (resource as manifesto.SpecificResource).Source as manifesto.ManifestResource;
    return  resource as unknown as manifesto.ManifestResource;
}

/*
Developer Note: Mar 23 2026
Am calling this class SceneRender just to cut down on the large and disparate
uses of the term Scene
*/
export class SceneRender {



    private manifest_render : IManifestRender;
    private scene_properties : manifesto.Scene;
    
    // a default color for background in X3D color convention, 0 is black, 1.0 is white 
    private readonly defaultBackground : [number, number, number]= [0.925,0.925,0.925];    
    
    private annotations : manifesto.AnnotationSet;
    
    public constructor( scene : manifesto.Scene, manifest_render:IManifestRender){        
        this.manifest_render = manifest_render;
        this.scene_properties = scene;
        this.annotations =  manifesto.AnnotationSet
                            .loadFromManifest(manifest_render.manifest)
                            .targetChainIncludes(scene.ResourceId);
        console.debug(`SceneRender.constructor: loaded ${this.annotations.length} annotations`);
        if ( this.manifest_render.x3dLib == undefined ){
            throw new Error("global this.manifest_render.x3dLib not defined in SceneRender.constuctor");
        }
    };
    
    // developer note 20261203
    // in following, ! is acting as typescript definition assertion operator
    // My promise that these will be defined before use.
    // In detail, they are defined in render function, or an Error wull be raised
    private scene_x3d!   : X3D.X3DScene;
    private model_layer! : X3D.LayerProxy;
    private label_layer! : X3D.LayerProxy;
    private proximity_id! : X3D.ProximitySensorProxy;
    
    private createNode( tag:string ) {
        //console.debug(`SceneRender.createNode ${tag}`);
        return this.scene_x3d.createNode(tag);
    }
    
    private createSFVec3f( vec:Vector3 ):X3D.SFVec3f{
        return new this.manifest_render.x3dLib.SFVec3f(vec.x,vec.y,vec.z);
    }
    
    private createSFRotation( rotation:Rotation ):X3D.SFRotation {
        return new this.manifest_render.x3dLib.SFRotation(...rotation.x3dArgs)
    }

    /**
    The lights object will be populated by values of the X3D *Light nodes 
    The name  of each property will be the IIIF id of the underlying IIIF Light resource
    **/
    private lights:Object = new Object();


    
    private navigationInfo?      : X3D.ConcreteNodeTypes["NavigationInfo"];
    private defaultLightsSwitch? : X3D.ConcreteNodeTypes["Switch"];
    
    get isHouseLightsOn():boolean | undefined {
        if ( this.navigationInfo === undefined) return undefined;
        return this.navigationInfo.headlight;
    }
    
    set isHouseLightsOn(value:boolean){
        if (this.navigationInfo != null)
            this.navigationInfo.headlight = value;
        if (this.defaultLightsSwitch != null)
            this.defaultLightsSwitch.whichChoice = (value)?0:-1;
    }
    
    // actors is an object whose property names are the IIIF ResourceId values
    // of an Annotation and the property values are strings such as "show", "hide",
    // "enable", "disable", ... as listed in the 4.0 spec at 
    private actors = new Object();
    
    /*
    Developer note: 13 Jan 2026 Functionally this should be put in the
    constructor, but I have a superstition against putting a instance constructor
    inside an await loop. 
    Clients should call this function asynchrously after constucting the
    SceneRender instance synchronously
    */
    public async render() : Promise<SceneHooks> {
        console.debug( `enter SceneRende.render for scene ${this.scene_properties?.id}`);
        
        try {
            this.scene_x3d =  await ( async ():Promise<X3D.X3DScene> => {
                const _x3d = await this.retrieve_x3d_init();
                if (_x3d == null) 
                    throw new Error(`scene initialization failed`);
                return _x3d;
            })();
            
            this.model_layer = ( ():X3D.LayerProxy => {
                return this.scene_x3d.getNamedNode("model_layer") as X3D.LayerProxy;
            })();
            
            this.label_layer = ( ():X3D.LayerProxy => {
                return this.scene_x3d.getNamedNode("label_layer") as X3D.LayerProxy;
            })();
            
            this.proximity_id = ( ():X3D.ProximitySensorProxy => {
                return this.scene_x3d.getNamedNode("proximity_id") as X3D.ProximitySensorProxy;
            })();

        } catch(inner_error){
            throw new Error("initializing x3d", {cause : inner_error});
        }
            
            this.addNavigationInfo(  this.scene_x3d.rootNodes );
            this.addDefaultLighting( this.model_layer.children );
            this.addBackground(      this.scene_x3d.rootNodes );
            
            this.scene_properties.Items.forEach( (page:manifesto.AnnotationPage) => {
                if (this.scene_x3d != null)
                    this.addAnnotationPage(this.model_layer.children, page);
            });
            

            const countLights = Object.getOwnPropertyNames(this.lights).length;
            console.info(`Manifest defined ${countLights} Light resources`);
            this.isHouseLightsOn = ( countLights == 0 );
            console.debug(`isHouseLights set to ${this.isHouseLightsOn}`)
            
            /*
            const nc = Object.getOwnPropertyNames(this.viewpoints).length;
            console.log(`manifest defines ${nc} viewpoints ${Object.getOwnPropertyNames(this.viewpoints)}`);
            if (this.defaultViewpoint != null)
                console.log(`default camera ${this.defaultViewpoint}`);
            else {
                console.debug(`creating defaultViewpoint`);
                this.defaultViewpoint = this.makeDefaultViewpoint();
                this.scene_x3d.rootNodes.push( this.defaultViewpoint );
            }
            */
            const cac_structures:manifesto.CACTriple[] = manifesto.cac_triples(this.annotations);
            
            const model_camera: CameraProperties = {
                type : CameraType.Perspective,
                fieldOfView : 45.0
            };
            
            cac_structures.forEach( (cac_triple:manifesto.CACTriple, index:number):void => {
                this.add_comment_activating_camera( cac_triple, 
                                                    model_camera,
                                                    index.toString());
            });
            
            
            
            await this.manifest_render.browser.replaceWorld(this.scene_x3d); 
            console.debug(`binding defaultViewpoint`);            
            //this.defaultViewpoint.set_bind = true;
            
            console.info(`Scene \n${this.scene_x3d.toXMLString()}`);

        
        
        
        return this as SceneHooks
    }
    
    
    private addNavigationInfo(container):void {
        const navInfo = this.createNode("NavigationInfo") as X3D.ConcreteNodeTypes["NavigationInfo"]
        navInfo.headlight = true;
        this.navigationInfo = navInfo;
        container.push(navInfo);
    }
    
    private addBackground(container):void {
        // rgb is the array of rgb values in [0.0..1.0] interval
        const rgb= (():ColorType => {
            const c : manifesto.Color | null = this.scene_properties.BackgroundColor;
            if (c == null) return this.defaultBackground;
            
            return ([c.red, c.green, c.blue]
                    .map( (v):number => Math.min(Math.round(v/0.255)*0.001, 1.0))) as ColorType;
        })();
                                
        const backGround = this.createNode("Background") as X3D.ConcreteNodeTypes["Background"];
        backGround.skyColor = new this.manifest_render.x3dLib.MFColor(
            new this.manifest_render.x3dLib.SFColor(...rgb)
        );
        container.push(backGround);
    }
    
    private addAnnotationPage(container, page: manifesto.AnnotationPage):void {
        const group  = this.createNode("Group") as X3D.ConcreteNodeTypes["Group"];
        page.Items.forEach( (anno:manifesto.Annotation):void => {
            this.addAnnotation( group.children , anno );
        });
        container.push(group);
    }
    
    private addDefaultLighting(container):void {
        const switchNode = this.createNode("Switch") as X3D.SwitchProxy;
        const groupNode  = this.buildAmbientLightArray(new X3DColor([1,1,1]), 1.0);
        console.info(`default light group \n${groupNode.toXMLString()}`);
        switchNode.children.push(groupNode);
        switchNode.whichChoice = 0;
        this.defaultLightsSwitch = switchNode;
        container.push(switchNode);
    }
    
    // Returns an X3D Grou node containing a set of directional lights
    // each with specified color and intensity, with a range of directions
    // intended to emulate ambient lighthing
    private buildAmbientLightArray(color:X3DColor, intensity:number)  {
        const groupNode  = this.createNode("Group")  as X3D.ConcreteNodeTypes["Group"];
        const directionData : AxesValues[] =
            [
                [0.0 , -0.81649658, -0.57735027],
                [-0.5, -0.81649658,  0.28867513],
                [+0.5, -0.81649658,  0.28867513],
                [ 0.0,  1.0,         0.0]
            ];
        directionData.forEach( (vec:AxesValues) => {
            const light = this.createNode("DirectionalLight") as X3D.DirectionalLightProxy;
            light.direction = new this.manifest_render.x3dLib.SFVec3f(...vec);
            light.global =    true;
            light.intensity = intensity ;
            light.ambientIntensity = 0.0;
            light.color = new this.manifest_render.x3dLib.SFColor(...color.x3dArgs);
            
            groupNode.children.push(light);        
        });    
        return groupNode;
    }
    
    private addAnnotation(container, anno:manifesto.Annotation):void {
        console.debug(`enter SceneRender.addAnnotation ${anno.id}`);
        try{
            const body:manifesto.JSONLDResource = ( ():manifesto.JSONLDResource =>{
                const rv: manifesto.JSONLDResource | null = anno.Body;
                if (rv == null){
                    const msg = `SceneRender.addAnnotation | no body property`;
                    throw new Error(msg);
                }
                return rv as manifesto.JSONLDResource
            })();
            
            const bodySource:manifesto.ManifestResource = thisOrSource(body);
            const target = anno.Target;
            
            //if (bodySource instanceof manifesto.Model)
            if ((bodySource as any).isModel )
                return this.addModel(container, anno);
    
            /*
            if ((bodySource as any).isCamera )
                return this.addCamera(container, anno);
            */
                
            if ((bodySource as any).isLight )
                return this.addLight(container, anno);
                
            console.warn(`unsupported body type ${body.ResourceType}`);
            return;
        } catch(error) {
            const msg = `SceneRender.addAnnotation : failed with ${error}`;
            console.error(msg);
            return;
        }
    }
    
    /*
    Developer Note Mar 23 2026
    For code readability this function has been separated into a separate method;
    but there is a precontract condition that the annotation.body has already been
    determined to be a model
    */
    private addModel(container: any , anno : manifesto.Annotation ):void{
               
        // precontract check
        const model:manifesto.Model = (():manifesto.Model => {
            const test:any = thisOrSource( anno.Body );
            if (test == null || ! test.isModel )
                throw new Error(`SceneRender.addMode: precontract violation: not a model`);
            return test as manifesto.Model;
        })();
             
        console.debug(`adding model ${model.id}`);
        
        const inline = this.createNode("Inline") as X3D.InlineProxy;
        inline.url = new this.manifest_render.x3dLib.MFString( model.id );
            
        const net_transforms =  [   ...TransformsForBody(anno.Body),
                                    TranslationForTarget(anno.Target) ];
                                      
        const placements = transformsToPlacements( net_transforms );
                
        const outerNode = placements.reduce( (accum: WrappedInline, placement: Placement):WrappedInline => {
                const newNode = this.createTransformNode(placement);
                if (newNode != null){
                    newNode.children.push(accum);
                    return newNode;
                }
                return accum;
            }, inline);        
        console.info(`model fragment \n${outerNode.toXMLString()}`);
        container.push(outerNode);
        return;                       
    }

    /*
    Developer Note Mar 23 2026
    For code readability this function has been separated into a separate method;
    but there is a precontract condition that the annotation.body has already been
    determined to be a camera
    
    Developer Note Mar 23 2026
    The Presentation 4 Spec editors have not clarified what would be the
    meaning of a Camera with  lookAt property subject to transforms from
    a SpecificResource wrapping. 
    */

    private addCamera(  container, anno : manifesto.Annotation):void{

        // precontract check
        const camera:manifesto.Camera = (():manifesto.Camera => {
            const test:any = thisOrSource( anno.Body );
            if (test == null || ! test.isCamera )
                throw new Error(`SceneRender.addCamera: precontract violation: not a camera`);
            return test as manifesto.Camera;
        })();
        
        // lookAt vs SpecificResource check
        if ((anno.Body as any).isSpecificResource && (camera.LookAt != null))
        {
            const msg:string = `SceneRender.addCamera | case of lookAt wrapped in SpecificResource not implemented`;
            throw new Error()
        }
        
        
                
        const camera_placement:Placement = ( () => {
            const placements =  transformsToPlacements(
                [   ...TransformsForBody(anno.Body),
                    TranslationForTarget(anno.Target) ]);
            if (placements.length > 1){
                console.warn(`invalid transforms for Camera body`);
            }
            return placements[0];
        })();                   
        
        
        const cameraLocation : Translation  =   camera_placement.translation;
            
        const [cameraOrientation, cameraCenter]  = ( (lookAt):[Rotation, Translation] => {
            console.debug(`addCamera: lookAt: ${lookAt}`);
            if (lookAt == null){
                return [ camera_placement.rotation,TranslationForTarget(anno.Target)];
            }
            else {
                const lookAtLocation:Translation = 
                    this.translation_from_lookat(lookAt as manifesto.JSONLDResource);
                                   
                const camera_rotation = (():Rotation =>{
                    console.debug(`camera_rotation from ${cameraLocation} to ${lookAtLocation}`);
                    const rvn = relativeRotation(lookAtLocation, cameraLocation );
                    if (rvn == null)
                        throw new Error(`SceneRender.addCamera : lookAt same place as camera`);
                    return rvn as Rotation
                })();
                return [ camera_rotation, lookAtLocation];
            }
        })( camera.LookAt );
        
        
        const cameraNode = (() => {
            if (camera.isPerspectiveCamera){
                const retVal = this.createNode("Viewpoint") as X3D.ViewpointProxy;
                const fov = (camera.FieldOfView ?? 45.0) * (Math.PI/180.0); // in radians
                retVal.fieldOfView = fov;
                return retVal;
            }
            throw new Error(`SceneRender.buildCameraNode unsupported camera`);       
        })();
        
        cameraNode.orientation = new this.manifest_render.x3dLib.SFRotation(...cameraOrientation.x3dArgs);
        
        cameraNode.position = new this.manifest_render.x3dLib.SFVec3f(...cameraLocation.x3dArgs);
        
        cameraNode.centerOfRotation = new this.manifest_render.x3dLib.SFVec3f(...cameraCenter.x3dArgs);
        
        
        /* update the Scene.viewpoints object
        All cameras created from manifest are entered with their id as name
        
        If cameras has no "default" Viepoint yet, and the Camera resource does not
        have hidden behavior, then the "default" [property is initialiized with this camera]
        */
        //this.viewpoints[anno.ResourceId] = cameraNode;
        
        //this.actors[anno.ResourceId] = Actors.Viewpoint(anno.ResourceId , this);
        
        /*
        if ( this.defaultViewpoint == null && 
            !anno.Behavior.includes("hidden")){
            this.defaultViewpoint = cameraNode;
        }
        */
        
        console.info(`camera fragment \n${cameraNode.toXMLString()}`);
        container.push( cameraNode );
        return;
    }
    

    private addLight(  container, anno : manifesto.Annotation):void {
        const light = (():manifesto.Light => {
            return thisOrSource( anno.Body ) as unknown as manifesto.Light;
        })();
        
        if ((light as any).isAmbientLight ||
            (light as any).isDirectionalLight ||
            (light as any).isSpotLight )
                return this.addX3Dv3Light(  container, anno );
                
        else{
            console.warn(`unsupported light type ${light.ResourceType}`);
            return;
        }
    }
    
    private addX3Dv3Light(  container, anno : manifesto.Annotation):void{
        
    
        const light = (():manifesto.Light => {
            return thisOrSource( anno.Body ) as unknown as manifesto.Light;
        })();
        console.info(`create  X3Dv3Light for ${light.ResourceType}`);
        
        
        // lookAt vs SpecificResource check
        if ((anno.Body as any).isSpecificResource && ((light as any).LookAt != null))
        {
            const msg:string = `SceneRender.addSpotLight | case of lookAt wrapped in SpecificResource not implemented`;
            throw new Error(msg);
        }
                
        const light_placement:Placement = ( () => {
            const placements =  transformsToPlacements(
                [   ...TransformsForBody(anno.Body),
                    TranslationForTarget(anno.Target) ]);
            if (placements.length > 1){
                console.warn(`invalid transforms for Light body`);
            }
            return placements[0];
        })();                   
        
        // nodeParameters will contain X3D specific parameters for the light
        const lightParameters = new Object();
        
        // all X3Dv3 lights have color, intensity, and ambientIntensity
        
        const lightLocation : Translation  =   light_placement.translation;
            
        const lightDirection  = ( (lookAt):Translation  => {
            if (lookAt == null){
                return directionFromOrientation(light_placement.rotation);
            }
            else{
                const lookAtLocation = this.translation_from_lookat(lookAt as manifesto.JSONLDResource);
                const dir = directionFromDisplacement(lightLocation,lookAtLocation);
                if (dir == null){
                    const msg = `SceneRender.addX3Dv3Light | light and lookAt at same location`;
                    throw new Error(msg);
                }
                return dir as Translation;
            }
            const msg = `SceneRender.addX3Dv3Light | unsupported lookAt resource ${lookAt.ResourceType}`;
            throw new Error(msg);
        })((light as any).LookAt);

        //const lightNode =  this.createNode("SpotLight") as X3D.SpotLightProxy;

        const lightColor = (():X3DColor => {
            // Developer Note: It is part of the manifesto.Light implementation
            // that a default color of white is returned if no value
            // is defined in the manifest.
            const lc:X3DColor = X3DColor.from_manifesto_color( light.Color);
            return lc;
        })();
        
        const lightIntensity:number = (():number => {
            const valueInstance = light.Intensity;
            if (valueInstance == null){
                const msg=`SceneRender.addSpotLight | intensity not specified, default to 1.0`;
                console.warn(msg);
                return 1.0;
            }
            return valueInstance.QuantityValue;
        })();   
        
        
        const angle_degrees = (light as any).Angle ?? 15.0;
        const angle = Math.max(0.0, Math.min( Math.PI/2, angle_degrees * Math.PI/180.0));        
        
        const lightNode = ( ()=> {
            if ((light as any).isAmbientLight){
                const rv = this.buildAmbientLightArray(
                    lightColor,
                    lightIntensity
                );            
                return rv;
            }
            if ((light as any).isDirectionalLight){
                const rv = this.createNode("DirectionalLight") as X3D.DirectionalLightProxy;
                rv.global=true;
                rv.ambientIntensity = 0.0;
                rv.intensity = lightIntensity;
                rv.color = new this.manifest_render.x3dLib.SFColor(...lightColor.x3dArgs);
                rv.direction = new this.manifest_render.x3dLib.SFVec3f(...lightDirection.x3dArgs);
                return rv;
            }
            if ((light as any).isSpotLight){
                const rv = this.createNode("SpotLight") as X3D.SpotLightProxy;
                rv.global=true;
                rv.ambientIntensity = 0.0;
                rv.intensity = lightIntensity;
                rv.color = new this.manifest_render.x3dLib.SFColor(...lightColor.x3dArgs);
                rv.direction = new this.manifest_render.x3dLib.SFVec3f(...lightDirection.x3dArgs);
                rv.location  = new this.manifest_render.x3dLib.SFVec3f(...lightLocation.x3dArgs);
                rv.beamWidth   = angle;
                rv.cutOffAngle = angle;
                return rv;
             }
            throw new Error(`unsupported light ${light.ResourceType}`);
        })();
        
        // add the light (or Group, for Ambient case) to the lights object
        this.lights[anno.ResourceId] = lightNode;
        
        console.info(`light fragment \n${lightNode.toXMLString()}`);
        container.push( lightNode );
        return;
    }
    
    createTransformNode(placement : Placement):X3D.ConcreteNodeTypes["Transform"] | null {
        let nullFlag : boolean = true;
        const retVal:X3D.ConcreteNodeTypes["Transform"] = this.createNode("Transform") as X3D.TransformProxy;
        if (!placement.rotation.isIdentity(1.0e-6)){
            nullFlag = false;
            retVal.rotation = new this.manifest_render.x3dLib.SFRotation(...placement.rotation.x3dArgs);
        }
        
        if (!placement.translation.isIdentity(1.0e-6)){
            nullFlag = false;
            retVal.translation = new this.manifest_render.x3dLib.SFVec3f(...placement.translation.x3dArgs);
        }
        
        if (!placement.scaling.isIdentity(1.0e-6)){
            nullFlag = false;
            retVal.scale = new this.manifest_render.x3dLib.SFVec3f(...placement.scaling.x3dArgs);
        }
        if (nullFlag) return null;
        return retVal;
    }
    
    /*
    Developer Note: 20260427 intention is that this function will handle these cases
    1. lookAt is a PointSelector
    2. lookAt is an annotation in th that also targets this scene
    3. 2 but wrapped in a SpecificResource whose selector is a PointSelector
    */
    private translation_from_lookat( lookAt:manifesto.JSONLDResource) : Translation {
        const lookAtType:string = lookAt.ResourceType;
        if (lookAtType == "PointSelector"){
            return Transform.from_manifesto_transform(lookAt as manifesto.PointSelector) as Translation;
        }
        if (lookAtType == "Annotation"){
            const lookat_anno_id = lookAt.ResourceId;
            const found_anno : manifesto.Annotation | null = 
                this.manifest_render.manifest.findAnnotationById( lookat_anno_id );
                
            if (found_anno == null){
                const msg:string = `SceneRender.translation_from_lookat : resource ${lookat_anno_id} not found`;
                throw new Error(msg);
            }
            else{
                {
                    const msg:string = `SceneRender.translation_from_lookat : resource ${lookat_anno_id} found`;
                    console.log(msg);
                }
                const lookAtTargetSource = thisOrSource(found_anno.Target);
                console.debug(`lookAtTargetSource ${lookAtTargetSource.ResourceId}`);
                if ( lookAtTargetSource.ResourceId != this.scene_properties.ResourceId ){
                    const msg = "SceneRender.translation_from_lookat | target mismatch: " +
                                `${lookAtTargetSource.ResourceId} to ${this.scene_properties.ResourceId}`;
                    throw new Error(msg);
                }
               
                return TranslationForTarget( found_anno.Target);
            }
        }
        const msg = `SceneRender.translation_from_lookat | unsupport type ${lookAtType}`;
        throw new Error(msg);
    }
    
    private async retrieve_x3d_init()
    {
        
        return  await this.manifest_render.browser.createX3DFromString(x3d_init);
        
    }
    
    
    private location_from_pointselector(ps: manifesto.PointSelector):Vector3{
        return (Transform.from_manifesto_transform(ps) as Translation).toVector3();
    }
    
    private location_from_lookat( lookAtOrNull:manifesto.JSONLDResource | null ) : Vector3 | null {
        if (lookAtOrNull == null) return null;
        const lookAt:manifesto.JSONLDResource =  lookAtOrNull;
        
        if (lookAt.ResourceType == "PointSelector"){
            return this.location_from_pointselector(lookAt as manifesto.PointSelector)            
        }
        
        if (lookAt.ResourceType == "Annotation"){
            const lookat_anno_id = lookAt.ResourceId;
            if (!this.annotations.containsById( lookat_anno_id )){
                const msg:string = `SceneRender.location_from_lookat_from_lookat : resource ${lookat_anno_id} not found`;
                throw new Error(msg);
            }
            const lookAt_anno:manifesto.Annotation = this.annotations.getById(lookat_anno_id);
            const targetExp:manifesto.BodyTargetExpansion = manifesto
                                                            .expand_annotation(lookAt_anno)
                                                            .target;     
            if (targetExp.specifier == null && targetExp.source.ResourceId == "Scene") 
                return new Vector3(0,0,0);
            if ((targetExp.specifier?.Selector as manifesto.JSONLDResource).ResourceType == "PointSelector"){
                // reminder: the "! below is the typescript non-null assertion operator
                return this.location_from_pointselector( targetExp.specifier!.Selector as manifesto.PointSelector );
            }
        }
        const msg = `SceneRender.translation_from_lookat | unsupported type ${lookAt.ResourceType}`;
        throw new Error(msg);
    }
    
    private location_from_manifesto_transforms( transforms:manifesto.ITransform[] ):Vector3{
        return transforms.map( (t:manifesto.ITransform):Transform =>
            Transform.from_manifesto_transform(t))
            .reduce( (accum:Vector3, t:Transform):Vector3 => {
                return t.applyToVector3(accum);
            }, new Vector3(0,0,0));
    }
    
    private rotation_from_manifesto_transforms( transforms:manifesto.ITransform[] ):Rotation{
        const placements =  transformsToPlacements(
            transforms.map( (t:manifesto.ITransform):Transform => 
                            Transform.from_manifesto_transform(t))
        );
        if (placements.length > 1){
            console.warn(`SceneRender.rotation_from_manifesto_transforms: invalid camera Transform`);
        }
        return placements[0].rotation;
    }
    
    private get_camera_geometry(camera_anno:manifesto.Annotation):CameraGeometry{
        const anno_expansion:manifesto.AnnotationExpansion = 
            manifesto.expand_annotation( camera_anno );
            
        if (!(anno_expansion.body.source as any).isCamera )
            throw new Error(`SceneRender.get_camera_geometry: invalid body`);
        const camera = (anno_expansion.body.source as any) as manifesto.Camera;
            
        const targetLocation = this
                .location_from_manifesto_transforms( anno_expansion.target.transforms );
                
        const bodyLocation   = this
                .location_from_manifesto_transforms( anno_expansion.body.transforms );
                
        const cameraLocation = new  Vector3().addVectors( targetLocation, bodyLocation);

        const cameraCenter =  this.location_from_lookat( camera.LookAt ) ?? targetLocation;
        
        console.debug(`SceneRender.get_camera_geometry : location ${cameraLocation} center ${cameraCenter}` );
        
        const cameraOrientation:Rotation = ( ()=> {
            if (camera.LookAt == null){
                return this.rotation_from_manifesto_transforms( anno_expansion.body.transforms );
            }
            else{
                const displacement = new Vector3().subVectors( cameraCenter, cameraLocation );
                return relative_rotation_from_displacement(displacement);
            };            
        })();
                                
        return {
            location : cameraLocation,
            center   : cameraCenter,
            orientation : cameraOrientation
        };
        
    }
    
    private add_comment_activating_camera(  cac_annotations:manifesto.CACTriple, 
                                            model_camera : CameraProperties,
                                            keystr:string="00"):void{
                                            
        if (model_camera.type != CameraType.Perspective){
            throw new Error( `SceneRender.add_comment_activating_camera: ${model_camera.type}`);
        }
        
        console.debug(`entering add_comment_activating_camera`);
        const protoName:string = `label_instance_${keystr}`;
        const protoinstance = this.scene_x3d.createProto("FloatingLabel") as X3D.X3DPrototypeInstanceProxy;
        
        const initValue = ((name:string, value) => {
            const field = protoinstance.getField(name);
            console.log(`add_comment_activating_camera.initValue : field ${name} is ${field.getType()} value ${value}`);
            if (field.getType() == this.manifest_render.x3dLib.X3DConstants.MFNode)
                (field as any).push(value);
            else
                field.setValue(value);
        });
        
        const groupNode = ( ():X3D.SFNode => {
            const retVal = this.createNode("Group") as X3D.GroupProxy;
            const shape:X3D.ShapeProxy = this.createNode("Shape") as X3D.ShapeProxy;
            const sphere:X3D.SphereProxy = this.createNode("Sphere") as X3D.SphereProxy;
            sphere.radius=0.015;
            
            shape.geometry = sphere;
            const appearance = this.createNode("Appearance") as X3D.AppearanceProxy;
            shape.appearance = appearance;
            const material = this.createNode("Material") as X3D.MaterialProxy;
            appearance.material = material;
            material.diffuseColor = new this.manifest_render.x3dLib.SFColor(0.0,0.7,0.0);
            retVal.children.push(shape);
            return retVal as X3D.SFNode;
        })();
        

        const camera_geometry=this.get_camera_geometry(cac_annotations.camera);
        const cameraResource:manifesto.Camera = manifesto.expand_annotation(
                                                    cac_annotations.camera
                                                ).body.source as any as manifesto.Camera;
        
        const commentExp = manifesto.expand_annotation(
            cac_annotations.commenting
        );
        
        const comment_text:string = ( ():string => {
            const comment_body:manifesto.JSONLDResource = commentExp.body.source;
            if (comment_body.ResourceType == "TextualBody")
                return (comment_body as manifesto.TextualBody).Value;
            return "NO COMMENT TEXT";
        })();
        
        
        const commentCenter:Vector3 = this.location_from_manifesto_transforms(
            commentExp.target.transforms
        );
        
        const target = new this.manifest_render.x3dLib.SFVec3f(
            commentCenter.x,
            commentCenter.y,
            commentCenter.z);
            
        const visibility = ( ()=>{
            const v =   new Vector3()
                        .subVectors(camera_geometry.location, commentCenter)
                        .normalize();
            return new this.manifest_render.x3dLib.SFVec3f(v.x,v.y,v.z);
        })();
        
       
        initValue("fieldOfView", Math.PI*(model_camera.fieldOfView/180.0));
        initValue("string", new this.manifest_render.x3dLib.MFString( [comment_text] ));
        initValue("target", target);
        initValue("visibility", visibility);
        /*
        const name = "label";
        const field = protoinstance.getField(name);
        console.log(`add_comment_activating_camera : field ${name} is ${field.getType()}`);
        field.push(groupNode);
        */
        
        this.scene_x3d.addNamedNode(protoName, protoinstance);
        this.label_layer.children.push(protoinstance);
        
        this.scene_x3d.addRoute(this.proximity_id, "position_changed", protoinstance,"position");
        this.scene_x3d.addRoute(this.proximity_id, "orientation_changed", protoinstance,"orientation");
        
        camera_geometry.center = commentCenter;
        
        
        const viewpointNode = this.createNode("Viewpoint") as X3D.ViewpointProxy;
        const fov = (cameraResource.FieldOfView ?? 45.0) * (Math.PI/180.0); // in radians
        viewpointNode.fieldOfView = fov;
        
        const apply_camera_geometry = ( (geom:CameraGeometry, vp:X3D.ViewpointProxy):void =>{
            vp.position =         this.createSFVec3f( geom.location);                                                
            vp.centerOfRotation = this.createSFVec3f( geom.center);
            vp.orientation      = this.createSFRotation( geom.orientation);
        });
        
        apply_camera_geometry(camera_geometry, viewpointNode);
        this.scene_x3d.addNamedNode(`model_viewpoint_${keystr}`, viewpointNode);
        this.model_layer.children.push(viewpointNode);
        
        const bool_trigger = this.createNode("BooleanTrigger") as X3D.BooleanTriggerProxy;
        this.scene_x3d.addNamedNode(`viewpoint_trigger_${keystr}`, bool_trigger);
        this.model_layer.children.push(bool_trigger);

        this.scene_x3d.addRoute(protoinstance, "touchTime", bool_trigger,"set_triggerTime");
        this.scene_x3d.addRoute(bool_trigger, "triggerTrue", viewpointNode,"set_bind");
        
        
        return;
    }
}


/*
class to wrap around a manifesto.Color instance to provide the interface to 
X3D Color node
*/
class X3DColor {
    readonly values:[number,number,number];
    
    constructor( _values: [number,number,number]){
        this.values = _values;
    }
    
    get x3dArgs():[number,number,number]{
        return this.values;
    }
    
    static from_manifesto_color( c : { red:number, green:number, blue:number } ){
        const conv = [c.red,c.green,c.blue].map( (v:number):number => 
        {
            return Math.min(1.0, Math.max(0.0, (v-0.5)/254.0));
        });
        return new X3DColor(conv as [number,number,number]);
    }
    
    static readonly WHITE = new X3DColor([1.0,1.0,1.0]);
}