import tkinter as tk
import pandas as pd
import matplotlib.pyplot as plt

def MtGraph():
	#from google.colab import drive
	#drive.mount('/content/drive', force_remount=True)
	

	data = pd.read_csv('C:/IEPdata/test_data.csv')
	
	#enter the min mag data
	minMag = eMinMag.get()
	#print("T0&minMag="+minMag)

	#drop the rows that have mag<minMag
	dropIndex = 0
	for mag in data.mag:
		if mag<float(minMag):			
			#print("index="+str(dropIndex))
			data.drop([dropIndex],axis=0,inplace = True)
		dropIndex=dropIndex+1

	plt.figure(figsize=(12,7))
	x = data.time
	y = data.mag
	plt.plot(x,y, ".")
	#print("x:"+str(x))
	#print("y:"+str(y))

	plt.title('MT graph')
	plt.xlabel('Time')
	plt.ylabel('Magnitute')
	
	mtBar = plt.bar(x,y, width = 0.1)

	#for annotation
	for Y in mtBar:
  		plt.annotate(format(Y.get_height(), '.1f'),
                   (Y.get_x() + Y.get_width() / 2,
                    Y.get_height()), ha='center', va='center',
                   size=10, xytext=(0, 6),
                   textcoords='offset points')
	#--------#print(data.time[::3])
	plt.xticks(data.time[::10])
	plt.title('MT graph')
	plt.xlabel('Time')
	plt.ylabel('Magnitute')
	#plt.legend()
	plt.show()


HEIGHT = 100
WIDTH = 300

root = tk.Tk()
canvas = tk.Canvas(root, height=HEIGHT, width=WIDTH)
canvas.pack()

frame = tk.Frame(root, bg='grey')

frame.place(relwidth=1, relheight=1)

#min mag entry
labelMinMag = tk.Label(root, text = "Entry T0&MinMag:")
labelMinMag.pack()
eMinMag = tk.Entry(root, bd = 5)
eMinMag.pack()

#eMinMag.insert(0,"Enter the min Mag:")

#button
button = tk.Button(frame, text="M-T Graph", command=MtGraph)
button.pack()

root.mainloop()